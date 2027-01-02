import { Check, CircleHelp, ClipboardList, FileText, ShieldCheck, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
type Localize = (en: string, zh: string) => string;

export type ApprovalResult = 'approved' | 'denied' | 'answered' | 'closed';
export type ApprovalKind = 'permission' | 'choice' | 'file' | 'plan';

export function WorkflowApprovalStatus({ label, state }: { label: string; state?: ApprovalResult }) {
  const Icon = state === 'denied' ? X : state === 'approved' || state === 'answered' ? Check : undefined;
  const cls =
    state === 'approved' || state === 'answered'
      ? 'is-approved'
      : state === 'denied'
        ? 'is-denied'
        : state === 'closed'
          ? 'is-closed'
          : '';
  return (
    <span className={`gate-risk-badge ${cls}`} style={{ marginLeft: 'auto' }}>
      {Icon ? (
        <Icon size={12} strokeWidth={2.5} aria-hidden="true" />
      ) : (
        <i className="ah-approval-beacon" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}

/**
 * Ported Lumina WorkflowApprovalCards unified frame:
 * Solid opaque card + kicker header + status badge + emerald shockwave on resolve.
 */
export function WorkflowApprovalCard({
  kind,
  title,
  id,
  notice,
  status,
  result,
  children,
  L,
}: {
  kind: ApprovalKind;
  title: string;
  id?: string;
  notice?: string;
  status: string;
  result?: ApprovalResult;
  children?: ReactNode;
  L: Localize;
}) {
  const labelId = useId();
  const prevResult = useRef<ApprovalResult | undefined>(result);
  const [shockwave, setShockwave] = useState(false);

  useEffect(() => {
    if (!prevResult.current && result && (result === 'approved' || result === 'answered')) {
      setShockwave(true);
      const timer = window.setTimeout(() => setShockwave(false), 850);
      prevResult.current = result;
      return () => window.clearTimeout(timer);
    }
    prevResult.current = result;
  }, [result]);

  const iconColor =
    kind === 'permission'
      ? 'var(--lum-amber)'
      : kind === 'file'
        ? 'var(--lum-emerald)'
        : 'var(--lum-blue)';

  const [Icon, category] =
    kind === 'permission'
      ? [ShieldCheck, L('Operation approval', '操作审批')]
      : kind === 'file'
        ? [FileText, L('File approval', '文件审批')]
        : kind === 'plan'
          ? [ClipboardList, L('Proposed plan', '执行方案')]
          : [CircleHelp, L('Your decision', '请求确认')];

  return (
    <section
      className={`lg-glass ah-transcript-card roppo-ui ${
        !result ? 'ah-glass-elevated' : shockwave ? 'km-shockwave-pop' : ''
      }`}
      data-workflow-id={id}
      data-kind={kind}
      data-result={result ?? 'pending'}
      aria-labelledby={labelId}
    >
      <header className="ah-card-kicker-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <Icon size={15} style={{ color: iconColor }} aria-hidden="true" />
          <span>{category}</span>
        </span>
        <WorkflowApprovalStatus label={status} state={result} />
      </header>

      <div className="ah-approval-body">
        <h3 id={labelId} style={{ margin: 0, fontSize: 14.5, fontWeight: 630, color: 'var(--lum-ink)' }}>
          {title}
        </h3>
        {kind !== 'choice' && notice && notice !== title && (
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--lum-ink-secondary)', lineHeight: 1.55 }}>
            {notice}
          </p>
        )}
        {children}
      </div>
    </section>
  );
}
