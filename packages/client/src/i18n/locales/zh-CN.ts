/**
 * 简体中文词典：key = 界面上的英文原文，value = 中文译文。
 *
 * - 新增词条只需在这里加一行；未收录的文案自动显示英文（不会出现裸 key）。
 * - 同一英文原文在不同语境需要不同译法时，用 `原文#语境` 作为 key
 *   （例如 `General#nav` 与 `General#settings`）。
 * - 插值占位符用 `{name}`，与调用点保持一致。
 */
export const zhCN: Record<string, string> = {
  // ---- 通用 ----
  Save: '保存',
  'Saving...': '保存中…',
  'Saving…': '保存中…',
  'Saved.': '已保存。',
  Cancel: '取消',
  Close: '关闭',
  Delete: '删除',
  Edit: '编辑',
  Create: '创建',
  Search: '搜索',
  'Loading...': '加载中…',
  'Loading…': '加载中…',
  'Network error.': '网络错误。',
  'Failed to save.': '保存失败。',
  'Something went wrong.': '出错了。',

  // ---- 语言设置 ----
  Language: '语言',
  'Interface language': '界面语言',
  'Applies to this browser only and overrides the company default.': '仅对当前浏览器生效，优先级高于全站默认语言。',
  'Default language': '默认语言',
  'Used for users who have not picked a language in this browser yet.': '用于尚未在浏览器中选择语言的用户。',
  'Follow browser': '自动（跟随浏览器）',
  'Default language saved.': '默认语言已保存。',
  'Failed to save default language.': '默认语言保存失败。',
  'Pick the language used by this browser and the site-wide default.':
    '设置本浏览器使用的语言，以及全站默认语言。',

  // ---- 导航/设置分组 ----
  'Connections#nav': '连接',
  'Settings#nav': '设置',
  'Audit#nav': '审计',
  'Sign out': '退出登录',
  'General#nav': '通用',
  'General#settings': '通用',
  'Global#nav': '全局',
  'Security#nav': '安全',
  'Authentication#nav': '认证',
  'Notifications#nav': '通知',
  'Recording#nav': '录制',
  'Backup & Restore#nav': '备份与恢复',
  'SSH Preferences#nav': 'SSH 偏好',
  'Active Sessions#nav': '活动会话',
  'Roles#nav': '角色',
  'Credentials#nav': '凭据',
  'Session Recordings#nav': '会话录制',

  // ---- 通用设置页 ----
  'Keyboard Shortcuts': '快捷键',
  'Command palette (Ctrl/Cmd+K)': '命令面板（Ctrl/Cmd+K）',
  'Opens the quick-connect palette from anywhere in the app.': '在应用任意位置唤起快速连接面板。',
};