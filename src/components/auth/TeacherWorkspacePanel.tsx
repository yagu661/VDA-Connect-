import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BookOpen,
  ChevronRight,
  ClipboardList,
  GraduationCap,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Button } from '@packages/ui';
import type {
  TeacherClassDetailDTO,
  TeacherClassStudentRowDTO,
  TeacherWorkspaceAssignmentDTO,
  TeacherWorkspaceProfileDTO,
} from '@packages/types';
import { authApi } from './authApi';
import { TeacherHomeworkTab } from './TeacherHomeworkTab';
import { TeacherAssessmentsTab } from './TeacherAssessmentsTab';

interface TeacherWorkspacePanelProps {
  accessToken: string;
}

export function TeacherWorkspacePanel({ accessToken }: TeacherWorkspacePanelProps) {
  const [workspaceTab, setWorkspaceTab] = useState<'roster' | 'homework' | 'assessments'>('roster');
  const [profile, setProfile] = useState<TeacherWorkspaceProfileDTO | null>(null);
  const [assignments, setAssignments] = useState<TeacherWorkspaceAssignmentDTO[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [classDetail, setClassDetail] = useState<TeacherClassDetailDTO | null>(null);
  const [students, setStudents] = useState<TeacherClassStudentRowDTO[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [rosterError, setRosterError] = useState('');

  const loadWorkspace = useCallback(async () => {
    setLoadingWorkspace(true);
    setError('');
    try {
      const [profileRes, assignRes] = await Promise.all([
        authApi.getTeacherProfile(accessToken),
        authApi.listTeacherWorkspaceAssignments(accessToken),
      ]);
      setProfile(profileRes.profile);
      setAssignments(assignRes.assignments);
      setSelectedClassId((prev) => {
        if (prev && assignRes.assignments.some((a) => a.classId === prev)) {
          return prev;
        }
        return assignRes.assignments[0]?.classId ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load your teacher workspace right now.'
      );
    } finally {
      setLoadingWorkspace(false);
    }
  }, [accessToken]);

  const loadClassRoster = useCallback(
    async (classId: string) => {
      setLoadingRoster(true);
      setRosterError('');
      try {
        const [detailRes, rosterRes] = await Promise.all([
          authApi.getTeacherClassDetail(accessToken, classId),
          authApi.listTeacherClassStudents(accessToken, classId, { limit: 25 }),
        ]);
        setClassDetail(detailRes.classDetail);
        setStudents(rosterRes.students);
        setNextCursor(rosterRes.nextCursor);
        setHasMore(rosterRes.hasMore);
      } catch (err) {
        setClassDetail(null);
        setStudents([]);
        setNextCursor(null);
        setHasMore(false);
        setRosterError(
          err instanceof Error ? err.message : 'Unable to load roster for this class.'
        );
      } finally {
        setLoadingRoster(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (!selectedClassId) {
      setClassDetail(null);
      setStudents([]);
      setNextCursor(null);
      setHasMore(false);
      return;
    }
    void loadClassRoster(selectedClassId);
  }, [selectedClassId, loadClassRoster]);

  const handleLoadMore = async () => {
    if (!selectedClassId || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    setRosterError('');
    try {
      const rosterRes = await authApi.listTeacherClassStudents(accessToken, selectedClassId, {
        limit: 25,
        cursor: nextCursor,
      });
      setStudents((prev) => [...prev, ...rosterRes.students]);
      setNextCursor(rosterRes.nextCursor);
      setHasMore(rosterRes.hasMore);
    } catch (err) {
      setRosterError(
        err instanceof Error ? err.message : 'Unable to load additional students.'
      );
    } finally {
      setLoadingMore(false);
    }
  };

  if (loadingWorkspace) {
    return (
      <div className="space-y-3 py-6 text-sm text-ink-secondary" role="status">
        Loading teacher workspace…
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl bg-danger-soft/40 border border-danger/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-sm text-danger">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => void loadWorkspace()}
        >
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Teacher Profile Summary */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-primary">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Assigned class workspace</span>
          </div>
          <h2 className="font-display text-lg font-semibold text-ink">
            {profile ? `Welcome, ${profile.displayName}` : 'Teacher Workspace'}
          </h2>
          <p className="text-xs text-ink-secondary">
            {profile?.schoolName}
            {profile?.employeeCode ? ` · ID ${profile.employeeCode}` : ''}
            {profile?.department ? ` · ${profile.department}` : ''}
            {profile?.qualification ? ` · ${profile.qualification}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right">
            <p className="text-xs text-ink-muted">Assigned classes</p>
            <p className="text-base font-semibold text-ink tabular-nums">
              {profile?.activeAssignmentCount ?? assignments.length}
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadWorkspace()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Empty Assignments State */}
      {assignments.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-surface-subtle/50 p-6 text-center space-y-2">
          <GraduationCap className="h-6 w-6 text-ink-muted mx-auto" aria-hidden="true" />
          <p className="text-sm font-medium text-ink">No classes assigned yet</p>
          <p className="text-xs text-ink-secondary max-w-md mx-auto">
            Your school administrator has not assigned any active classes or subjects to your account.
            Once assigned, your class roster will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="Teacher workspace sections"
            className="inline-flex flex-wrap items-center p-1 rounded-xl bg-surface-subtle gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={workspaceTab === 'roster'}
              onClick={() => setWorkspaceTab('roster')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[36px] ${
                workspaceTab === 'roster'
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              Class Roster
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceTab === 'homework'}
              onClick={() => setWorkspaceTab('homework')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[36px] ${
                workspaceTab === 'homework'
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
              Homework & Assignments
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceTab === 'assessments'}
              onClick={() => setWorkspaceTab('assessments')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors min-h-[36px] ${
                workspaceTab === 'assessments'
                  ? 'bg-surface text-ink shadow-sm'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Award className="h-3.5 w-3.5" aria-hidden="true" />
              Assessments & Marks
            </button>
          </div>

          {workspaceTab === 'homework' ? (
            <TeacherHomeworkTab accessToken={accessToken} assignments={assignments} />
          ) : workspaceTab === 'assessments' ? (
            <TeacherAssessmentsTab accessToken={accessToken} assignments={assignments} />
          ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Assigned Class Selector */}
          <div className="lg:col-span-4 space-y-2.5" aria-label="Your assigned classes">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted px-1">
              Your Assigned Classes
            </h3>
            <div className="space-y-2">
              {assignments.map((item) => {
                const isSelected = item.classId === selectedClassId;
                return (
                  <button
                    key={item.assignmentId}
                    type="button"
                    onClick={() => setSelectedClassId(item.classId)}
                    className={`w-full text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-primary bg-primary/5 shadow-xs'
                        : 'border-border bg-surface hover:bg-surface-subtle/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink truncate">
                          {item.classDisplayName}
                        </p>
                        <p className="text-xs text-ink-secondary mt-0.5">
                          {item.academicYearLabel} · {item.activeStudentCount} active{' '}
                          {item.activeStudentCount === 1 ? 'student' : 'students'}
                        </p>
                      </div>
                      <ChevronRight
                        className={`h-4 w-4 shrink-0 mt-0.5 transition-colors ${
                          isSelected ? 'text-primary' : 'text-ink-muted'
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-[11px]">
                      {item.isClassTeacher && (
                        <span className="font-medium text-primary">Class teacher</span>
                      )}
                      <span className="text-ink-muted">
                        {item.subjects.length}{' '}
                        {item.subjects.length === 1 ? 'subject' : 'subjects'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Class Detail & Read-Only Roster */}
          <div className="lg:col-span-8 space-y-4">
            {loadingRoster ? (
              <div
                className="rounded-xl border border-border bg-surface p-6 text-sm text-ink-secondary"
                role="status"
              >
                Loading class roster…
              </div>
            ) : rosterError ? (
              <div className="rounded-xl bg-danger-soft/40 border border-danger/25 p-4 text-sm text-danger flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{rosterError}</span>
              </div>
            ) : classDetail ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-border bg-surface-subtle/40 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-ink">
                        {classDetail.displayName}
                      </h3>
                      <p className="text-xs text-ink-secondary">
                        Academic Year {classDetail.academicYearLabel}
                        {classDetail.isClassTeacher ? ' · You are the Class Teacher' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                      <Users className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                      <span className="tabular-nums">
                        {classDetail.activeStudentCount} active{' '}
                        {classDetail.activeStudentCount === 1 ? 'student' : 'students'}
                      </span>
                    </div>
                  </div>

                  {classDetail.subjects.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-2 border-t border-border/70">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
                        <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        Subjects:
                      </span>
                      {classDetail.subjects.map((subj) => (
                        <span key={subj.id} className="text-xs text-ink">
                          <span className="font-mono text-[11px] text-ink-secondary mr-1">
                            {subj.code}
                          </span>
                          {subj.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Roster Table */}
                <div className="rounded-xl border border-border overflow-hidden bg-surface">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-border bg-surface-subtle/60 text-ink-secondary font-medium">
                          <th className="py-2.5 px-3.5 w-16">Roll</th>
                          <th className="py-2.5 px-3.5">Student</th>
                          <th className="py-2.5 px-3.5">Admission ID</th>
                          <th className="py-2.5 px-3.5 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {students.length === 0 ? (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-6 px-3.5 text-center text-ink-muted"
                            >
                              No active students are currently enrolled in this class.
                            </td>
                          </tr>
                        ) : (
                          students.map((stu) => (
                            <tr key={stu.studentId} className="hover:bg-surface-subtle/40">
                              <td className="py-2.5 px-3.5 font-mono text-ink-secondary tabular-nums">
                                {stu.rollNumber}
                              </td>
                              <td className="py-2.5 px-3.5 font-medium text-ink">
                                {stu.displayName}
                              </td>
                              <td className="py-2.5 px-3.5 font-mono text-ink-secondary">
                                {stu.admissionCode}
                              </td>
                              <td className="py-2.5 px-3.5 text-right capitalize text-ink-secondary">
                                {stu.enrollmentStatus}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  {hasMore && nextCursor && (
                    <div className="border-t border-border px-3.5 py-2.5 flex justify-end bg-surface-subtle/30">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={loadingMore}
                        onClick={() => void handleLoadMore()}
                      >
                        {loadingMore ? 'Loading…' : 'Load more students'}
                      </Button>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-ink-muted">
                  Student contact details, parent mobile numbers, and administrative records are
                  restricted to school administrators.
                </p>
              </div>
            ) : null}
          </div>
        </div>
          )}
        </div>
      )}
    </div>
  );
}
