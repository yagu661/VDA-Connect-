import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { BookLoader } from '@packages/ui';
import type { BookLoaderPhase } from '@packages/types';

describe('BookLoader signature lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts opening when loading begins, enters looping, and keeps looping seamlessly while loading', () => {
    const phases: BookLoaderPhase[] = [];

    render(
      <BookLoader
        isLoading={true}
        openDurationMs={300}
        cycleDurationMs={1000}
        closeDurationMs={300}
        onPhaseChange={(p) => phases.push(p)}
      >
        <div>Loaded results</div>
      </BookLoader>
    );

    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'opening');
    expect(screen.queryByText('Loaded results')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'looping');
    expect(phases).toContain('looping');

    // Still loading after 2 full cycles -> must remain looping and NOT reveal results
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'looping');
    expect(screen.queryByText('Loaded results')).not.toBeInTheDocument();
  });

  it('finishes only the remaining active cycle and closes smoothly BEFORE revealing results when loading completes mid-cycle', () => {
    const phases: BookLoaderPhase[] = [];

    const { rerender } = render(
      <BookLoader
        isLoading={true}
        openDurationMs={200}
        cycleDurationMs={1000}
        closeDurationMs={300}
        onPhaseChange={(p) => phases.push(p)}
      >
        <div>Loaded results</div>
      </BookLoader>
    );

    // Move into looping
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'looping');

    // Advance 600ms into the 1000ms cycle (400ms remaining)
    act(() => {
      vi.advanceTimersByTime(600);
    });

    // Data arrives mid-cycle -> must enter finishing_cycle and STILL hide results
    rerender(
      <BookLoader
        isLoading={false}
        openDurationMs={200}
        cycleDurationMs={1000}
        closeDurationMs={300}
        onPhaseChange={(p) => phases.push(p)}
      >
        <div>Loaded results</div>
      </BookLoader>
    );
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'finishing_cycle');
    expect(screen.queryByText('Loaded results')).not.toBeInTheDocument();

    // After 399ms it must still be finishing the active cycle
    act(() => {
      vi.advanceTimersByTime(399);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'finishing_cycle');

    // At 400ms remaining elapsed -> enters closing (still NOT revealed)
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'closing');
    expect(screen.queryByText('Loaded results')).not.toBeInTheDocument();

    // Advance through closing -> enters done and reveals results
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText('Loaded results')).toBeInTheDocument();
    expect(phases).toEqual(['looping', 'finishing_cycle', 'closing', 'done']);
  });

  it('closes cleanly without entering a page-turn loop when loading completes during opening', () => {
    const phases: BookLoaderPhase[] = [];

    const { rerender } = render(
      <BookLoader
        isLoading={true}
        openDurationMs={200}
        cycleDurationMs={1000}
        closeDurationMs={250}
        onPhaseChange={(p) => phases.push(p)}
      >
        <div>Quick result</div>
      </BookLoader>
    );

    rerender(
      <BookLoader
        isLoading={false}
        openDurationMs={200}
        cycleDurationMs={1000}
        closeDurationMs={250}
        onPhaseChange={(p) => phases.push(p)}
      >
        <div>Quick result</div>
      </BookLoader>
    );

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole('status')).toHaveAttribute('data-book-phase', 'closing');
    expect(screen.queryByText('Quick result')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByText('Quick result')).toBeInTheDocument();
    expect(phases).toEqual(['closing', 'done']);
  });

  it('stops safely on failure, displays error message, and triggers retry callback', () => {
    const onRetry = vi.fn();

    render(
      <BookLoader
        isLoading={false}
        error="Could not load attendance."
        onRetry={onRetry}
      >
        <div>Loaded results</div>
      </BookLoader>
    );

    expect(screen.getByRole('alert')).toHaveAttribute('data-book-phase', 'error');
    expect(screen.getByText('Could not load attendance.')).toBeInTheDocument();
    expect(screen.queryByText('Loaded results')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('cleans up pending timers cleanly when unmounted while loading', () => {
    const { unmount } = render(
      <BookLoader isLoading={true} openDurationMs={200} cycleDurationMs={1000} closeDurationMs={200} />
    );
    const pendingBefore = vi.getTimerCount();
    expect(pendingBefore).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the school motto ONLY in fullscreen size and supports reduced motion', () => {
    const { rerender } = render(
      <BookLoader isLoading={true} size="sm" reducedMotion />
    );
    expect(screen.queryByText('Learn • Grow • Shine')).not.toBeInTheDocument();

    rerender(<BookLoader isLoading={true} size="md" reducedMotion />);
    expect(screen.queryByText('Learn • Grow • Shine')).not.toBeInTheDocument();

    rerender(<BookLoader isLoading={true} size="fullscreen" reducedMotion />);
    expect(screen.getByText('Learn • Grow • Shine')).toBeInTheDocument();
  });
});
