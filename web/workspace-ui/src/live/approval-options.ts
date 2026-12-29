import type { ApprovalMode } from '../data/harness';

// Both controls edit the same per-owner default. Keep the exceptions visible
// at the decision point, including when no device is currently connected.
export const approvalOptions = [
  {
    value: 'ask',
    label: '请求批准',
    description: '写文件、执行命令等操作前先询问你。接收其他设备发来的任务需要此模式。',
  },
  {
    value: 'full',
    label: '无需审批',
    description: '新任务可在已有权限内自动执行。助理向其他设备发送或停止任务，仍需你逐次批准。',
  },
] as const satisfies readonly { value: ApprovalMode; label: string; description: string }[];

export const approvalText = {
  '审批策略': 'Approval policy',
  '新任务的默认审批策略': 'Approval for new tasks',
  '审批策略：{mode}（点击切换）': 'Approval policy · {mode} (change)',
  '请求批准': 'Ask for approval',
  '无需审批': 'No approval',
  '写文件、执行命令等操作前先询问你。接收其他设备发来的任务需要此模式。':
    'Ask before editing files or running commands. Required to receive tasks from another device.',
  '新任务可在已有权限内自动执行。助理向其他设备发送或停止任务，仍需你逐次批准。':
    'Run new tasks within existing permissions. Your assistant still needs approval each time it sends or stops a task on another device.',
};
