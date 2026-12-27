import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle, ArrowUpRight, ChevronRight, CircleCheck, CircleDashed, CircleHelp, Clock3,
  FileSearch, Fingerprint, GitCommitHorizontal, History,
} from 'lucide-react';
import type { DeliveryCoverage, DeliveryEvidence } from '../../../shared/delivery-evidence';
import { useOpenEvidence } from '../live/evidence-navigation';
import { useUiText } from '../live/interfaceText';
import { CopyButton } from './preserved/CopyButton';

const integrityText = {
  checked: '已核对副本，内容与交付记录一致',
  computed: '已计算副本摘要，早期交付没有原始摘要',
  recorded: '仅显示交付记录，尚未重新核对文件内容',
  retained: '下载时将重新检查原文件和访问权限',
  missing: '找不到完整副本，暂时无法下载',
  mismatch: '副本与交付记录不一致，暂时无法下载',
};
const reviewText = {
  pending: '等待验收', running: '验收进行中', passed: '任务已通过验收', failed: '任务未通过验收',
  insufficient: '验收依据不足', errored: '验收未完成', stale: '验收记录已失效',
};
const stepReviewText = { ...reviewText, passed: '步骤已通过验收', failed: '步骤未通过验收' };
const coverageText = {
  unchecked: '未找到覆盖本版的检查', unknown: '无法确认本版的检查结果',
  previous: '仅较早版本通过检查，未覆盖本版', different: '检查记录与本版不匹配',
  commit: '检查对应的提交不同，无法确认本版', pending: '本版等待检查', running: '正在检查本版',
  program: '本版已通过文件检查', agent: '涉及本版的验收项已通过', both: '本版已通过文件检查和评审',
  file_exists: '仅确认本版文件存在', text_contains: '本版已通过文本匹配检查',
  json_equals: '本版已通过 JSON 值检查', xlsx_cell_equals: '本版已通过表格数据检查',
  failed: '涉及本版的检查未通过',
};
const coverageIcon = {
  unchecked: CircleDashed, unknown: CircleHelp, previous: History, different: AlertCircle, commit: GitCommitHorizontal,
  pending: Clock3, running: Clock3, passed: CircleCheck, failed: AlertCircle,
};

export function EvidenceCoverage({ coverage = { state: 'unchecked' }, conversationId }: {
  coverage?: DeliveryCoverage; conversationId: string;
}) {
  const t = useUiText();
  const open = useOpenEvidence();
  // An older host may only know about task acceptance and digest checks.
  const { state } = coverage;
  const Icon = coverageIcon[state];
  const label = state === 'passed' ? coverage.rule ?? coverage.method : state;
  return <div className="evidence-coverage" data-state={state}>
    <span><Icon size={15} />{t(coverageText[label])}</span>
    {state === 'previous' && <button type="button" className="evidence-action"
      onClick={() => open({ conversationId, deliveryId: coverage.deliveryId })}>
      {t('查看较早版本')}<ArrowUpRight size={14} />
    </button>}
  </div>;
}

const verificationText = {
  pending: '正在本机计算摘要…',
  match: '所选文件与这份摘要一致',
  different: '所选文件与这份摘要不一致',
  limit: '本机核对支持 64 MB 以内的文件。可以复制 SHA-256 自行核对。',
  unsupported: '此浏览器暂不支持本机核对。可以复制 SHA-256 自行核对。',
  failed: '读取失败，请重新选择文件。',
};

function VerifyLocalFile({ sha256, size }: { sha256: string; size: number }) {
  const t = useUiText();
  const input = useRef<HTMLInputElement>(null);
  const turn = useRef(0);
  const [result, setResult] = useState<keyof typeof verificationText>();
  useEffect(() => () => { turn.current++; }, []);
  async function verify(file: File) {
    const id = ++turn.current;
    if (file.size !== size) return setResult('different');
    setResult('pending');
    try {
      // No upload or file path collection. Cap browser memory and compare only
      // against this selected version, even if a second file was picked meanwhile.
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      if (id !== turn.current) return;
      const hex = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
      setResult(hex === sha256 ? 'match' : 'different');
    } catch {
      if (id === turn.current) setResult('failed');
    }
  }
  function choose() {
    if (size > 64 * 1024 * 1024) return setResult('limit');
    if (!globalThis.crypto?.subtle) return setResult('unsupported');
    input.current?.click();
  }
  return <>
    <input type="file" hidden ref={input} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void verify(file);
    }} />
    <button className="evidence-action" type="button" title={t('只在本机读取，不上传文件')} onClick={choose}>
      <FileSearch size={14} />{t('核对本地文件')}
    </button>
    {result && <span role="status" className="evidence-result" data-result={result}>
      {result === 'match' && <CircleCheck size={14} />}
      {result === 'different' && <AlertCircle size={14} />}
      {t(verificationText[result])}
    </span>}
  </>;
}

export function EvidenceVerification({ data, format }: {
  data: DeliveryEvidence; format: (date: number) => string;
}) {
  const t = useUiText();
  const { integrity, size, sha256 } = data.version;
  const { approvedAt, inspected, acceptance, project } = data.reviews;
  const missing = integrity === 'missing' || integrity === 'mismatch';
  const combined = inspected && integrity === 'checked';
  return <>
    <section className="evidence-section">
      <h3>{t('文件核对')}</h3>
      <p className="evidence-check" data-error={missing || undefined}>
        {missing ? <AlertCircle size={15} /> : integrity === 'checked' && <Fingerprint size={15} />}
        {t(combined ? '副本摘要与交付记录和主机检查记录一致' : integrityText[integrity])}
      </p>
      {inspected && !combined && <p className="evidence-note">{t('主机检查记录与文件摘要一致')}</p>}
      {sha256 && <div className="evidence-digest">
        <details>
          <summary><ChevronRight size={13} />SHA-256 <code>{sha256.slice(0, 10)}…{sha256.slice(-6)}</code></summary>
          <code className="evidence-full-hash">{sha256}</code>
        </details>
        <CopyButton className="evidence-icon" label={t('复制完整 SHA-256')} value={sha256} />
        <VerifyLocalFile sha256={sha256} size={size} />
      </div>}
    </section>
    {!!(approvedAt || acceptance || project) && <section className="evidence-section">
      <h3>{t('审阅与验收')}</h3>
      {approvedAt && <p>{t('用户已确认交付此版本')} · {format(approvedAt)}</p>}
      {acceptance && <p>{t((acceptance.scope === 'step' ? stepReviewText : reviewText)[acceptance.state])} · {format(acceptance.at)}</p>}
      {project && <div className="evidence-project">
        <GitCommitHorizontal size={15} />{t('关联项目提交')} <code title={project.sha}>{project.sha.slice(0, 10)}</code>
        <CopyButton className="evidence-icon" label={t('复制提交哈希')} value={project.sha} />
        {project.check && t(project.check === 'passed' ? '项目测试通过' : '项目测试失败')}
      </div>}
      {acceptance && <p className="evidence-note">{t(acceptance.cited
        ? '验收引用了包含本版的执行记录。'
        : '验收快照包含本版，未直接引用该执行记录。')}</p>}
    </section>}
  </>;
}
