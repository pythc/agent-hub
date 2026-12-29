import { useInterfacePreferences } from './interfacePreferences';
import { useUiText } from './interfaceText';

const english: Record<string, string> = {
  主助理: 'Lead', 协调者: 'Router', 执行助理: 'Worker', 子助理: 'Subagent', 验证: 'Verification',
  重新规划: 'Replanning', 计划审查: 'Plan review', 记忆: 'Memory', 辅助任务: 'Other tasks', 后台监测: 'Monitoring',
  工作流: 'Workflow', 工作流提炼: 'Workflow capture', 今天: 'Today',
  '近 365 天 Token 数': 'Tokens (365 days)', '峰值 Token 数': 'Daily peak', 最长主会话调用: 'Longest direct call',
  当前连续天数: 'Current streak', 最长连续天数: 'Best streak', 'Token 活动': 'Token activity',
  每日: 'Daily', 每周: 'Weekly', 累计: 'Cumulative', 少: 'Less', 多: 'More', 本周: 'This week',
  '近 365 天': 'Last 365 days', 当前总计: 'Total', 未上报: 'Not reported', 总量未上报: 'Total not reported', 暂无调用: 'No calls',
  '未记录模型': 'Unknown model', '未记录连接': 'Unknown connection', '尚未选择会话': 'No chat selected',
  按日期查看用量: 'Usage by date', 上次记录: 'Last reading', 发送前计数: 'Preflight count',
  当前会话上下文: 'Current context', 窗口上限: 'Context limit', 窗口占用: 'Context used',
  已用: 'Used', 窗口上限未知: 'Context limit unknown', 暂无上下文窗口数据: 'No context data yet',
  'Muse Code 参考窗口': 'Muse Code reference window', 模型输入上限: 'Model input limit', 模型目录窗口: 'Model catalog window',
  缓存命中: 'Cache hits', 打开上下文明细: 'View context', '近 7 天': '7 days', '近 30 天': '30 days',
  调用次数: 'Calls', '输入 / 输出 / 缓存明细': 'Token breakdown', 模型调用次数: 'Model calls',
  未拆分: 'Unsplit', 其他输入: 'Other input', 输入: 'Input', 输出: 'Output', 缓存: 'Cached', 其中缓存: 'Cached',
  连接名称和类型来自当前设置: 'Connection details use current settings.',
  按模型与连接拆解: 'By model and connection', 这个时间范围内还没有模型调用: 'No model calls in this period.',
  按助理角色与任务拆解: 'By role and task', 暂无角色用量: 'No usage by role.', 清除日期筛选: 'Clear date filter',
  '近 30 天有 {calls}的用量不完整。仅统计已上报的 Token。': 'Incomplete usage for {calls} in the last 30 days. Only reported tokens are included.',
  '用量明细暂不可用。': 'Usage details are unavailable.',
  '操作未完成，请稍后重试。': 'Could not load usage. Please try again.',
  '后台监测用量暂不可用。': 'Monitoring usage is temporarily unavailable.',
  '部分用量缺失，仅统计已上报的 Token。': 'Some usage is missing. Only reported tokens are included.',
  '旧版记录无法区分明细中的零值和缺失值，均显示为 —。': 'Older records do not separate zero from missing values in the breakdown. Both are shown as —.',
  '— 表示没有明细，部分数据仅统计已上报的值。': '— means no breakdown. Partial counts include reported values only.',
};

export function useUsageText() {
  const fallback = useUiText();
  const en = useInterfacePreferences().language === 'en';
  const t = (label: string) => en && Object.hasOwn(english, label) ? english[label] : fallback(label);
  const calls = (n: number) => en ? n + (n === 1 ? ' call' : ' calls') : n + ' 次调用';
  const days = (n: number) => en ? n + (n === 1 ? ' day' : ' days') : n + ' 天';
  return { t, en, calls, days };
}
