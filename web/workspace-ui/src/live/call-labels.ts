const TOOL_ZH_NAMES: Record<string, string> = {
  direct_read: '读取项目文件',
  direct_search: '搜索项目文件',
  direct_edit: '编辑文件',
  direct_list: '列出项目文件',
  direct_propose: '提出文件修改',
  direct_deliver: '交付文件',
  file_patch: '编辑文件',
  file_change: '修改文件',
  resource_read: '读取工具资源',
  workspace_shell: '运行命令',
  workspace_terminal: '运行终端命令',
  browser_capture: '查看截图',
  chat_send_images: '发送图片',
  direct_attachment: '读取附件',
  view_image: '查看图片',
  chat_skill_load: '加载技能',
  chat_team_template: '加载团队模板',
  tool_search: '查找工具',
  tool_describe: '查看工具参数',
  tool_result: '读取工具结果',
  code_mode: '批量调用工具',
  connector_tool_search: '查找连接器工具',
  mcp_search: '查找 MCP 服务',
  mcp_manage: '管理 MCP 连接',
  direct_connector_read: '按委派读取',
  direct_delegate: '分派子任务',
  assistant_message: '向助手发消息',
  team_status: '查看协作进度',
  team_review: '验收阶段报告',
  todo_read: '查看任务清单',
  todo_write: '更新任务清单',
  read_artifact: '读取助手提案',
  apply_artifact: '应用助手提案',
  team_memory: '访问 Meko 团队记忆',
  router_memory: '读取记忆',
  router_skill: '查看可用技能',
  connector_tool_call: '调用连接工具',
  'opencode/websearch': '搜索网页',
  'opencode/webfetch': '读取网页',
  'opencode/webfetch_batch': '批量读取网页',
  agent_spawn: '分派子任务',
};

const actionTitles: Record<string, Record<string, string>> = {
  browser_control: { open: '打开网页', navigate: '打开网页', screenshot: '截取网页画面', snapshot: '查看网页', click: '点击网页控件' },
  workspace_browser: { open: '打开网页', navigate: '打开网页', screenshot: '截取网页画面', snapshot: '查看网页' },
  desktop_control: { get_desktop_state: '查看桌面', get_window_state: '查看窗口', click: '点击桌面控件' },
  workspace_terminal: { open: '打开终端', run: '运行终端命令', interrupt: '中断终端命令', close: '关闭终端' },
  team_memory: { search: '检索 Meko 团队记忆', save: '保存到 Meko 团队记忆' },
  router_memory: { query: '检索记忆', inspect: '读取记忆', propose: '提出记忆条目' },
  router_skill: { list: '查找技能', read: '读取技能' },
  job_control: { report: '读取助手报告', integrate: '合并助手工作', workspace: '查看助手工作区', stop: '停止任务' },
  roppo_remote: {
    send: '发送到远程 Roppo', stop: '停止远程任务', receipt: '核对远端回执',
    list: '查看配对设备', refresh: '读取共享会话', view: '查看远程会话',
  },
  roppo_goal: { create: '登记长期委托', inspect: '核对委托', list: '查看长期委托', update: '更新委托进度' },
  roppo_manage: {
    take_goal: '接下群内委托', create: '新建助理', update_roppo: '修改助理', delete_roppo: '删除助理',
    create_group: '创建群聊', group_info: '查看群成员', invite: '邀请成员',
    remove_members: '移除成员', set_members: '更新群成员', leave_group: '退出群聊',
    rename_group: '修改群名', delete_group: '删除群聊', send_group: '发送群消息',
    send_private: '发送私信', history: '读取聊天历史', list: '查看助理与群聊',
  },
};

export function toolActionTitle(call: { name: string; action?: string; trace?: { kind?: string } }) {
  const kind = call.trace?.kind;
  const actions = Object.hasOwn(actionTitles, call.name) && actionTitles[call.name];
  if (actions && call.action && Object.hasOwn(actions, call.action)) return actions[call.action];
  if (call.name === 'workspace_shell' && kind === 'command') return TOOL_ZH_NAMES[call.name];
  if (call.name === 'web_search') return '搜索网页';
  if (call.name === 'web_read') return '读取网页';
  if (['opencode/websearch', 'opencode/webfetch', 'opencode/webfetch_batch'].includes(call.name)) return TOOL_ZH_NAMES[call.name];
  if (kind === 'website') return '打开';
  if (kind === 'command') return '运行';
  if (kind === 'read') return '读取';
  if (kind === 'search') return '搜索';
  if (kind === 'edit') return '编辑';
  return Object.hasOwn(TOOL_ZH_NAMES, call.name) ? TOOL_ZH_NAMES[call.name] : '调用工具';
}
