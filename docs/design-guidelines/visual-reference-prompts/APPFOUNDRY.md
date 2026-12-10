# 视觉参考图 Prompt Guide v3

[原始套件](README.md)及[组合示例](examples/prompt_composition_example.md)来自用户提供的 `gpt-image-visual-reference-prompts-v3-tob-toc.zip`。每页使用[全局设计基础](prompts/00_global_design_foundation.txt)与对应的一种页面模式。

| 页面 | To B | To C |
| --- | --- | --- |
| 产品界面 | [Application UI](prompts/01_tob_application_ui.txt)。适合员工、团队、商家及管理员的工作流程。 | [Consumer Product UI](prompts/02_toc_consumer_product_ui.txt)。适合个人消费、浏览、创作或个人效率流程。 |
| 公开 Web 落地页 | [To B Landing Page](prompts/03_tob_landing_page.txt)。围绕企业购买或决策者、可证实的业务价值及已确认的转化动作。 | [To C Landing Page](prompts/04_toc_landing_page.txt)。围绕消费者需求、使用场景及已确认的购买、下载或注册动作。 |

产品界面按当前页面的主要使用者选模式，落地页按该页面向的购买者或决策者选模式。同一项目可以同时有商家后台、消费者端和面向不同人群的落地页，各页沿用项目主风格与品牌令牌。落地页独立定义首屏 H1、章节 H2 和阅读正文。默认共用标题字族，通过字号、字重和行高建立层级。需要独立展示字时，为 H1 选择额外字体。可选的 `typography.landing` 记录字体栈，`hero` 继承 `heading`，`heading` 继承 `body`。正文可直接用有语言回退的系统字体，已有项目也可继续使用旧 `typography.landingFamily`。

页面规划可用 `pages.json` 的可选 `visualReferenceAudience` 字段记录明确的 `tob` 或 `toc`。字段缺省时，原型阶段根据已确认规格、该页关联流程和受众从同类页面的两种模式中选用一种。受众表述仍不明确时，按主要任务暂定选择，记录假设并沿用两类模式共通的视觉原则。增量运行只为受影响页面选择模式。旧协议的页面沿用产品界面类型。

前端有对应页面截图时收到 [Frontend Implementation](prompts/05_frontend_implementation.txt)，对照布局、字级、间距、组件尺寸和响应式状态。已确认的产品范围、设计系统、组件库、内容与可访问性要求决定实际页面。附件中的示例用于说明 Prompt 的组织方式。

工作器用隔离 Chromium 渲染自包含 HTML，并通过本地截图索引交接。附件内的 GPT-Image API 接入说明适用于手工使用原始套件。
