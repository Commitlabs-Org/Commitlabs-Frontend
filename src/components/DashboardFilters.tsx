'use client';

import {
  COMMITMENT_STATUSES,
  type CommitmentSort,
  type CommitmentStatusFilter,
} from '@/lib/commitments';

const STATUS_LABELS: Record<CommitmentStatusFilter, string> = {
  all: 'All statuses',
  active: 'Active',
  pending_funding: 'Pending funding',
  matured: 'Matured',
  settled: 'Settled',
  exited: 'Exited',
  disputed: 'Disputed',
  violated: 'Violated',
};

const SORT_OPTIONS: ReadonlyArray<{ value: CommitmentSort; label: string }> = [
  { value: 'maturity', label: 'Maturity (soonest first)' },
  { value: 'amount', label: 'Amount (low to high)' },
  { value: 'created', label: 'Created (newest first)' },
];

interface DashboardFiltersProps {
  q: string;
  status: CommitmentStatusFilter;
  sort: CommitmentSort;
  onSearchChange: (q: string) => void;
  onStatusChange: (status: CommitmentStatusFilter) => void;
  onSortChange: (sort: CommitmentSort) => void;
}

export function DashboardFilters({
  q,
  status,
  sort,
  onSearchChange,
  onStatusChange,
  onSortChange,
}: DashboardFiltersProps) {
  return (
    <div className="card row between wrap filter-bar" role="search" aria-label="Filter commitments">
      <div className="row wrap gap">
        <label>
          <span>Search commitments</span>
          <input
            type="search"
            value={q}
            placeholder="Search by ID or asset"
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </label>
        <label>
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => onStatusChange(e.target.value as CommitmentStatusFilter)}
          >
            <option value="all">{STATUS_LABELS.all}</option>
            {COMMITMENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Sort by</span>
          <select
            value={sort}
            onChange={(e) => onSortChange(e.target.value as CommitmentSort)}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
