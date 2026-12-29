import { useInsightText } from './insight-text';
import { useInterfacePreferences } from './interfacePreferences';

const english: Record<string, string> = {
  '已结束': 'Finished', '等待中': 'Waiting', '结果未知': 'Unconfirmed',
  '首问': 'First question', '续问': 'Follow-up', '项目': 'Project', '分支': 'Branch',
  '远程操作': 'Remote request', '其他来源': 'Other',
  '按模型': 'By model', '按版本': 'By version', '按日期': 'By date', '按工具': 'By tool',
  '耗时': 'Duration', '请求结果': 'Outcomes', '重试与等待': 'Retries & waits',
  '用量': 'Usage', '交付与审阅': 'Files & reviews',
  '样本': 'Runs', '耗时中位数': 'Median time', '计时样本': 'Timed runs', '已结束 / 失败': 'Finished / failed',
  '取消 / 未知': 'Cancelled / unknown', '失败调用 / 调用': 'Failed / calls',
  '重试后结束 / 曾重试': 'Finished / retried', '重试数 / 有记录': 'Retries / logged runs',
  '有审批的等待中位数': 'Median approval wait', 'Token 中位数': 'Median tokens', '估价中位数': 'Median estimate',
  '用量样本': 'Metered runs', '发布文件': 'Published files', '同意 / 拒绝': 'Approved / denied',
  '待审阅': 'Pending review', '调用': 'Calls', '活跃中位数': 'Median active time', '失败调用': 'Failed calls',
  '所选记录中没有可列出的工具。': 'No tools recorded for this selection.',
  '未记录或不完整': 'Unknown or partial', '工作模式': 'Mode', '接收时的版本': 'Version at intake',
  '时间上限': 'Time limit', '不限时': 'No limit', '接收时的权限': 'Access at intake',
  '本轮时间上限': 'Turn time limit', '模型调用上限': 'Model call limit', '模型未记录': 'Model not recorded',
  '模型记录': 'Recorded models',
  '记录不完整': 'Partial', '模型重试': 'Model retries', '审批数 / 等待': 'Approvals / wait',
  '同意 / 拒绝 / 待审阅': 'Approved / denied / pending', '输入 / 输出': 'Input / output',
  '未命名': 'Untitled', '活跃时间': 'Active time', '本轮明细达到上限，部分统计不完整。': 'This run reached the detail limit. Some counts are partial.',
  '本轮结果': 'Run details', '查看该工具': 'Show this tool', '执行详情': 'Call details',
  '条形深色为中位数，浅色为 P90。点击某一行可查看对应样本。':
    'Darker bars show the median. Lighter bars show P90. Select a row to filter runs.',
  '仅统计请求作业。已结束不代表验收通过，进行中和等待中的请求仍计入样本。':
    'Job outcomes are separate from acceptance. Counts include active and waiting requests.',
  '等待只统计有明确决定时间的人工审批，重叠只计一次。重试取自有记录的模型尝试。':
    'Approval wait uses recorded human decisions and counts overlaps once. Retries come from logged model attempts.',
  '用量和估价只计入数据完整的已结束样本，包括失败和取消。':
    'Usage and estimates require complete data from closed runs, including failures and cancellations.',
  '按发布文件和文件审阅记录分别计数。审阅通过不代表外部系统已经确认。':
    'Published files and file approvals are counted separately. Approval does not confirm external delivery.',
  '每轮同名工具的重叠区间只计一次。中位数和 P90 仅使用计时完整的轮次。':
    'Overlapping calls of the same tool count once per run. Median and P90 require complete timing.',
  '同首问和设置': 'Same prompt and settings', '相同文字': 'Matching text',
  '混合汇总': 'Combine different questions', '逐条查看': 'Browse individual runs',
  '首问、权限、时间上限和记录的运行设置一致。模型、版本和外部状态可能不同。':
    'First prompt, access, time limits and recorded settings match. Models, versions and external state may differ.',
  '仅本轮开头的提问相同。补充指令、历史、权限或文件可能不同。':
    'Only the opening prompt matches. Later instructions, history, access and files may differ.',
  '包含不同问题，仅供观察整体变化。': 'This overview can include different questions. Use it to explore trends.',
  '选择相同提问后，可按模型、版本、日期或工具对比。':
    'Choose a repeated question to compare by model, version, date or tool.',
  '已载入的记录还没有相同提问。可载入更早的样本或选择混合汇总。':
    'No repeated questions in these runs. Load older runs or combine different questions.',
  '选择对比样本': 'Choose runs to compare', '原样本组已不可用': 'Selection no longer available',
  '会话范围': 'Conversation scope', '当前会话': 'This chat', '所有会话': 'All chats',
  '统计时间范围': 'Date range', '近 {n} 天': 'Last {n} days', '不限时间': 'All time',
  '按模型对比时，名称相同的模型会合并，即使连接不同。模型名称缺失或不全的记录单独归组。':
    'Model groups use recorded names across connections. Runs with missing or partial model names form a separate group.',
  '部分记录已不可用，请刷新或切换会话范围。': 'Some records are unavailable. Refresh or change the scope.',
  '加载对比记录失败。': 'Could not load runs.', '已载入 {n} 条': '{n} loaded', '载入更早记录': 'Load earlier runs',
  '搜索问题、模型、版本或工具': 'Search prompts, models, versions or tools',
  '筛选已载入的记录': 'Filter loaded runs', '分组方式': 'Group by', '对比指标': 'Measure',
  '{n} 条记录只有部分明细。': '{n} runs have partial details.', '运行记录': 'Runs', '取消分组筛选': 'All groups',
  '如何统计': 'How this is measured', '筛选运行结果': 'Filter outcomes', '所有结果': 'All outcomes',
  '需要关注': 'Needs attention', '部分成功': 'Mixed results', '调用被拒绝': 'Denied calls',
  '验收未通过或证据不足': 'Failed or inconclusive reviews', '未记录验收': 'No final review', '验收': 'Validation',
  '工具结果': 'Tool outcomes', '失败 / 部分成功': 'Failed / mixed', '拒绝 / 取消': 'Denied / cancelled',
  '有验收的样本': 'Reviewed runs', '通过 / 未通过': 'Passed / failed', '证据不足': 'Inconclusive',
  '部分成功 / 未知': 'Mixed / unknown', '验收通过 / 未通过 / 证据不足': 'Goals passed / failed / inconclusive',
  '未记录': 'Not recorded', '{n} 次调用失败': 'Failed calls · {n}', '{n} 批部分成功': 'Mixed batches · {n}',
  '{n} 次调用未知': 'Unknown calls · {n}', '{n} 次被拒绝': 'Denied · {n}', '{n} 次已取消': 'Cancelled · {n}',
  '{n} 项验收未通过': 'Failed reviews · {n}', '{n} 项证据不足': 'Inconclusive reviews · {n}',
  '每批调用计一次。部分成功表示同一批里有成功项，也有失败或跳过的项。':
    'Batches count once. A mixed batch contains successful and failed or skipped items.',
  '每个目标只计当前有效的最终验收。一轮可能有多个目标。没有记录时显示横线，文件审批单独统计。':
    'Only the current final verdict counts for each goal. A run may have multiple goals. A dash means no verdict. File approvals are separate.',
  '结果筛选只影响下方记录。需要关注包括失败、部分成功、未知、拒绝、取消或验收问题。选中工具后只筛选该工具的调用。':
    'Outcome filters apply to the list below. Attention covers failures, mixed or unknown results, denials, cancellations and review issues. Selecting a tool limits the filter to its calls.',
  '只统计已载入的可见请求，不含已归档会话。按接收时间所在的本地日期统计，最近几天包含今天。设置中的「用量」按调用开始日期汇总当前 Roppo 的模型调用，含后台任务。':
    'Includes visible requests loaded from unarchived chats. Ranges use local intake dates and include today. Usage in Settings counts model calls across this Roppo instance by start date, including background tasks.',
  '耗时从首次已记录的活动到最后一次活动，可能包含审批等待。只用已结束、失败或取消且计时完整的样本计算分布。':
    'Time runs from the first to the last recorded activity and can include waits. Distributions use fully timed closed runs, including failures and cancellations.',
  'P90 使用升序排列的第 90 百分位向上取整。样本较少时，它可能等于最大值。':
    'P90 uses the nearest rank. In a small sample this can be the maximum.',
  '版本、时间上限和权限取自接收时的记录。未观测到的数据用横线表示。':
    'Version, timeout and access come from the admission record. A dash marks missing data.',
  '此范围内暂无可对比的请求。': 'No requests in this range.', '查看所有时间和会话': 'Show all dates and chats',
};

export function useComparisonText() {
  const original = useInsightText();
  const translate = useInterfacePreferences().language === 'en';
  return (label: string, n?: number | string) => {
    if (!translate || !Object.hasOwn(english, label)) return original(label, n);
    return n === undefined ? english[label] : english[label].replace('{n}', String(n));
  };
}
