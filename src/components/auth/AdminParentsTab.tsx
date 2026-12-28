import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Eye, RefreshCw, ShieldAlert, UserCheck, Users } from 'lucide-react';
import { AnimatedModal, Button, Card, EmptyState, Input } from '@packages/ui';
import type {
  ParentDetailDTO,
  ParentDirectoryItemDTO,
  StaffAccountStatus,
} from '@packages/types';
import { authApi } from './authApi';

interface AdminParentsTabProps {
  accessToken: string;
  schoolId: string;
  onDataChanged: () => void;
}

export function AdminParentsTab({
  accessToken,
  schoolId,
  onDataChanged,
}: AdminParentsTabProps) {
  const [parents, setParents] = useState<ParentDirectoryItemDTO[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [statusFilter, setStatusFilter] = useState<'' | StaffAccountStatus>('');
  const [search, setSearch] = useState('');

  const [detailTarget, setDetailTarget] = useState<ParentDetailDTO | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [linkStudentId, setLinkStudentId] = useState('');
  const [linkRelationship, setLinkRelationship] = useState<'mother' | 'father' | 'guardian'>('guardian');
  const [linkBusy, setLinkBusy] = useState(false);

  const [statusTarget, setStatusTarget] = useState<ParentDirectoryItemDTO | null>(null);
  const [nextStatus, setNextStatus] = useState<StaffAccountStatus>('suspended');
  const [statusReason, setStatusReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState('');

  const [revokeLinkId, setRevokeLinkId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const loadParents = useCallback(
    async (cursor?: string | null) => {
      setLoading(true);
      setError('');
      try {
        const res = await authApi.listParents(accessToken, schoolId, {
          accountStatus: statusFilter || undefined,
          search: search.trim() || undefined,
          limit: 25,
          cursor: cursor || undefined,
        });
        setParents((prev) => (cursor ? [...prev, ...res.parents] : res.parents));
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load parent directory.');
      } finally {
        setLoading(false);
      }
    },
    [accessToken, schoolId, search, statusFilter]
  );

  useEffect(() => {
    void loadParents(null);
  }, [loadParents]);

  const openDetail = async (parentUid: string) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const res = await authApi.getParentDetail(accessToken, parentUid, schoolId);
      setDetailTarget(res);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to load parent record.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleStatusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusTarget) return;
    setStatusBusy(true);
    setStatusError('');
    try {
      await authApi.updateParentStatus(accessToken, statusTarget.uid, {
        schoolId,
        accountStatus: nextStatus,
        statusReason,
      });
      setStatusTarget(null);
      setStatusReason('');
      await loadParents(null);
      if (detailTarget?.parent.uid === statusTarget.uid) {
        await openDetail(statusTarget.uid);
      }
      onDataChanged();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to update parent account status.');
    } finally {
      setStatusBusy(false);
    }
  };

  const handleLinkStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailTarget || !linkStudentId.trim()) return;
    setLinkBusy(true);
    setDetailError('');
    try {
      await authApi.linkParentToStudent(accessToken, {
        schoolId,
        parentUid: detailTarget.parent.uid,
        studentId: linkStudentId.trim(),
        relationship: linkRelationship,
      });
      setLinkStudentId('');
      await openDetail(detailTarget.parent.uid);
      await loadParents(null);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to link student.');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleApproveLink = async (linkId: string) => {
    if (!detailTarget) return;
    setDetailError('');
    try {
      await authApi.approveParentLink(accessToken, linkId, {
        schoolId,
        note: 'Verified and approved via parent directory.',
      });
      await openDetail(detailTarget.parent.uid);
      await loadParents(null);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to approve link.');
    }
  };

  const handleRevokeLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailTarget || !revokeLinkId) return;
    setDetailError('');
    try {
      await authApi.revokeParentLink(accessToken, revokeLinkId, {
        schoolId,
        reason: revokeReason,
      });
      setRevokeLinkId(null);
      setRevokeReason('');
      await openDetail(detailTarget.parent.uid);
      await loadParents(null);
      onDataChanged();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to revoke link.');
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-ink flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" aria-hidden="true" />
              Parent directory &amp; child links
            </h3>
            <p className="text-xs text-ink-muted mt-0.5">
              Review verified parent accounts, linked children, pending approvals, and account suspension status. Blind indexes and password hashes are never exposed.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => void loadParents(null)}
            disabled={loading}
          >
            Refresh
          </Button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="flex-1">
            <Input
              id="parent-dir-search"
              label="Filter current page"
              placeholder="Search by parent name, masked mobile, or UID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5 sm:w-48">
            <label htmlFor="parent-status-filter" className="text-xs font-medium text-ink-secondary">
              Account status
            </label>
            <select
              id="parent-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as '' | StaffAccountStatus)}
              className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="deactivated">Deactivated</option>
            </select>
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
            {error}
          </div>
        )}

        {parents.length === 0 ? (
          <EmptyState
            title={loading ? 'Loading parents…' : 'No parent accounts found'}
            description="Registered parents matching the selected status filter appear here automatically."
          />
        ) : (
          <div className="divide-y divide-line">
            {parents.map((p) => (
              <div
                key={p.uid}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold text-ink">{p.displayName}</p>
                    <span
                      className={`text-[10px] font-medium px-2 py-0.5 rounded-md capitalize ${
                        p.accountStatus === 'active'
                          ? 'bg-success-soft text-success'
                          : 'bg-danger-soft text-danger'
                      }`}
                    >
                      {p.accountStatus}
                    </span>
                    {p.pendingLinkCount > 0 && (
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-warning-soft text-warning">
                        {p.pendingLinkCount} pending
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-ink-secondary">
                    <span className="font-mono">{p.mobileMasked}</span> · {p.approvedLinkCount} approved link(s)
                  </p>
                  {p.statusReason && p.accountStatus !== 'active' && (
                    <p className="text-[11px] text-danger">Reason: {p.statusReason}</p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<Eye className="h-3.5 w-3.5" />}
                    onClick={() => void openDetail(p.uid)}
                  >
                    Manage Links
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={
                      p.accountStatus === 'active' ? (
                        <ShieldAlert className="h-3.5 w-3.5" />
                      ) : (
                        <UserCheck className="h-3.5 w-3.5" />
                      )
                    }
                    onClick={() => {
                      setStatusTarget(p);
                      setNextStatus(p.accountStatus === 'active' ? 'suspended' : 'active');
                      setStatusReason('');
                      setStatusError('');
                    }}
                  >
                    {p.accountStatus === 'active' ? 'Suspend' : 'Reactivate'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {hasMore && nextCursor && (
          <div className="flex justify-center pt-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadParents(nextCursor)}
              disabled={loading}
            >
              {loading ? 'Loading…' : 'Load more parents'}
            </Button>
          </div>
        )}
      </Card>

      {/* Parent Detail & Link Management Modal */}
      <AnimatedModal
        isOpen={Boolean(detailTarget) || detailLoading}
        onClose={() => {
          setDetailTarget(null);
          setRevokeLinkId(null);
          setDetailError('');
        }}
        title={detailTarget ? `${detailTarget.parent.displayName} — Linked Children` : 'Loading parent…'}
      >
        {detailLoading && !detailTarget ? (
          <p className="text-xs text-ink-muted">Loading parent record…</p>
        ) : detailTarget ? (
          <div className="space-y-4">
            <div className="rounded-xl bg-surface-subtle p-3.5 text-xs space-y-1">
              <p>
                <strong className="text-ink">Mobile:</strong>{' '}
                <span className="font-mono">{detailTarget.parent.mobileMasked}</span>
              </p>
              <p>
                <strong className="text-ink">Status:</strong>{' '}
                <span className="capitalize">{detailTarget.parent.accountStatus}</span>
              </p>
              <p>
                <strong className="text-ink">Account UID:</strong>{' '}
                <span className="font-mono">{detailTarget.parent.uid}</span>
              </p>
            </div>

            {detailError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                {detailError}
              </div>
            )}

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-ink">Linked students ({detailTarget.linkedStudents.length})</h4>
              {detailTarget.linkedStudents.length === 0 ? (
                <p className="text-xs text-ink-muted">No student links recorded for this parent yet.</p>
              ) : (
                <div className="divide-y divide-line rounded-xl border border-line px-3">
                  {detailTarget.linkedStudents.map((l) => (
                    <div key={l.linkId} className="py-2.5 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-ink">{l.studentDisplayName}</p>
                          <p className="text-[11px] text-ink-secondary">
                            {l.className}, {l.sectionName} · Roll {l.rollNumber} ·{' '}
                            <span className="font-mono">{l.admissionCode}</span>
                          </p>
                          <p className="text-[11px] text-ink-muted capitalize">
                            {l.relationship} · Link: {l.verificationStatus.replace('_', ' ')} · Student: {l.enrollmentStatus}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {l.verificationStatus === 'pending_review' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                              onClick={() => void handleApproveLink(l.linkId)}
                            >
                              Approve
                            </Button>
                          )}
                          {l.verificationStatus !== 'revoked' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setRevokeLinkId(l.linkId);
                                setRevokeReason('');
                              }}
                            >
                              Revoke
                            </Button>
                          )}
                        </div>
                      </div>
                      {l.revokeReason && (
                        <p className="text-[11px] text-danger">Revoked: {l.revokeReason}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {revokeLinkId && (
              <form onSubmit={handleRevokeLink} className="space-y-2.5 rounded-xl border border-danger/30 bg-danger-soft/30 p-3">
                <Input
                  id="revoke-link-reason"
                  label="Reason for revoking link"
                  placeholder="Minimum 5 characters for audit trail"
                  value={revokeReason}
                  onChange={(e) => setRevokeReason(e.target.value)}
                  required
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="secondary" onClick={() => setRevokeLinkId(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm">
                    Confirm revoke
                  </Button>
                </div>
              </form>
            )}

            <form onSubmit={handleLinkStudent} className="space-y-2.5 pt-2 border-t border-line">
              <h4 className="text-xs font-semibold text-ink">Approve additional student link</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <Input
                    id="link-student-id"
                    label="Student ID"
                    placeholder="e.g. stu-..."
                    value={linkStudentId}
                    onChange={(e) => setLinkStudentId(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="link-relationship" className="text-xs font-medium text-ink-secondary">
                    Relationship
                  </label>
                  <select
                    id="link-relationship"
                    value={linkRelationship}
                    onChange={(e) => setLinkRelationship(e.target.value as 'mother' | 'father' | 'guardian')}
                    className="h-10 rounded-[10px] border border-line bg-surface px-2.5 text-sm text-ink"
                  >
                    <option value="mother">Mother</option>
                    <option value="father">Father</option>
                    <option value="guardian">Guardian</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={linkBusy}>
                  {linkBusy ? 'Linking…' : 'Create approved link'}
                </Button>
              </div>
            </form>
          </div>
        ) : null}
      </AnimatedModal>

      {/* Parent Status Transition Modal */}
      <AnimatedModal
        isOpen={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        title={
          statusTarget
            ? `${nextStatus === 'active' ? 'Reactivate' : 'Update'} Parent Account`
            : 'Parent status'
        }
      >
        {statusTarget && (
          <form onSubmit={handleStatusSubmit} className="space-y-4">
            <p className="text-xs text-ink-secondary">
              Suspending or deactivating <strong className="text-ink">{statusTarget.displayName}</strong> immediately invalidates active sessions.
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="parent-next-status" className="text-xs font-medium text-ink-secondary">
                New account status
              </label>
              <select
                id="parent-next-status"
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value as StaffAccountStatus)}
                className="h-10 rounded-[10px] border border-line bg-surface px-3 text-sm text-ink"
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="deactivated">Deactivated</option>
              </select>
            </div>
            <Input
              id="parent-status-reason"
              label="Mandatory audit reason"
              placeholder="Explain why this account status is changing"
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              required
            />
            {statusError && (
              <div role="alert" className="rounded-xl bg-danger-soft text-danger text-xs px-3.5 py-2.5">
                {statusError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setStatusTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={statusBusy}>
                {statusBusy ? 'Saving…' : 'Save status'}
              </Button>
            </div>
          </form>
        )}
      </AnimatedModal>
    </div>
  );
}
