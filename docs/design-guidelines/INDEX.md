# 界面与动效设计参考

设计阶段先从目标受众、主任务、使用频率和设备约束确定方向，再选基础视觉、表达风格、表面、布局和动效。增量项目优先沿用现有令牌、组件和交互；只有当前需求出现明确缺口时才扩展设计系统。将选择依据和采用的参考条目写进生成项目的设计文档。

| 资料 | 用途 |
| --- | --- |
| [Minimal Frontend](../../skills/minimal-frontend/SKILL.md) | 精简界面信息、文案和控件，保留完成任务需要的反馈与操作。 |
| [Vercel Web Interface Guidelines](../../skills/web-design-guidelines/SKILL.md) | AppFoundry 的 Web 交互、表单、可访问性和性能规则，附上游参考链接。 |
| [Motion Design](../../skills/motion-design/SKILL.md) | 动效机会、动作编排、Web 和 Expo 实现，以及故障定位与验收。 |
| [Interface Design](../../skills/interface-design/SKILL.md) | 根据界面用途选择信息结构，并沿用户任务核对真实页面。 |
| [Design System](../../skills/design-system/SKILL.md) | 统一语义令牌、组件状态和阶段交接。 |
| [React Best Practices](../../skills/react-best-practices/SKILL.md) | 审查使用 React 的代码中的请求、状态、渲染与包体。 |
| [Flow Verification](../../skills/flow-verification/SKILL.md) | 用现有浏览器或设备测试验证选定流程，并选择适合的截图、断言和事件证据。 |
| [视觉参考图 Prompt Guide v3](visual-reference-prompts/APPFOUNDRY.md) | 按各页受众和页面类型选择 To B 或 To C 原型模块，并指导前端对照截图实现。 |
| [AppFoundry 设计库](style-library/README.md) | 26 种界面风格和 15 种动效的可搜索目录与指南，含原创样式图、真实网页案例和参考资料。 |
| [界面风格选型](style-selection.md) | 根据受众、任务、设备和增量范围确定视觉方向。 |
| [Landing Page 案例检索](landing-references/README.md) | 按产品问题查找真实站点、证据范围和渲染截图。 |
| [Landing Page Design](../../skills/landing-page-design/SKILL.md) | 按阶段提供转化策略、页面结构和 E2E 指引，使用项目主风格与令牌。 |

## 流水线中的设计技能

AppFoundry 从自己的 `skills/` 目录读取固定版本的 Markdown，按阶段和平台将相关规则传入 Codex。设计、页面规划和接口契约以此细化适用的界面规范，原型、实现、联调和修复沿用这些规则。Web 使用本项目的界面规则，Web 和移动端分别读取对应的动效实现章节。上游指南以链接归因。接口契约、联调、修复和独立验收按阶段使用用户流程和证据规则。独立验收中的 UI 指南限于冻结 UI 用例及其平台。生成项目通过自己的设计规范、lint 和 E2E 延续可复用的约束。

## 第三方参考

- Impeccable 用于区分 Operate、Read、Persuade、Experience 等界面用途，以及构建前的视觉策略和渲染验收。 [项目与作者](https://github.com/pbakaus/impeccable) · [Apache-2.0](https://github.com/pbakaus/impeccable/blob/main/LICENSE) · [上游 NOTICE](https://github.com/pbakaus/impeccable/blob/main/NOTICE.md)

许可及资料范围见 [归因记录](../../THIRD_PARTY_NOTICES.md)。
