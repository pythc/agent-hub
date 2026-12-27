import type { UsageStatistics } from '../../../../../src/usage-contract';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { SettingsButton } from './SettingsControls';
import { useSettingsResource, useConfiguration } from './settings-data';
import { useUsageText } from '../../live/usage-text';
import { UsageSettingsTab } from './UsageSettingsTab';

export function UsageSettings({onOpenContext}: {onOpenContext?: () => void}) {
  const { t, calls } = useUsageText();
  const workspace = useWorkspaceData();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const config = useConfiguration();
  const usage = useSettingsResource<UsageStatistics>('/api/usage-statistics?' + new URLSearchParams({
    days:'30', overview:'year', timeZone,
  }));
  const data = usage.value;
  if (usage.refreshing || !workspace) return <p className="settings-loading" role="status">{t('正在加载…')}</p>;
  if (!data?.overview) return <div className="settings-notice" role="alert">
    <span>{t(usage.error ?? '用量明细暂不可用。')}</span>
    <SettingsButton onClick={usage.reload}>重试</SettingsButton>
  </div>;
  return <>
    <UsageSettingsTab overview={data.overview} backends={config.value?.current.config.backends ?? {}}
      activeBotName={workspace.bots.find(bot => bot.id === workspace.selected)?.name ?? t('尚未选择会话')}
      currentUsage={workspace.usage} onOpenContextInspector={onOpenContext} />
    {data.total.incompleteCalls > 0 && <p className="settings-loading">
      {t('近 30 天有 {calls}的用量不完整。仅统计已上报的 Token。').replace('{calls}', calls(data.total.incompleteCalls))}
    </p>}
    {data.watchdogUnavailable && <p className="settings-loading">{t('后台监测用量暂不可用。')}</p>}
  </>;
}
