# GPT-Image Visual Reference Prompt Kit — v3

这版把 **To B / To C** 明确拆开，并且分别覆盖应用内部 UI 和营销 Landing Page。

适用工作流：

**产品需求 / 页面描述 → GPT-Image 视觉参考图 → 前端实现**

## Prompt 结构

### 通用基础
- `prompts/00_global_design_foundation.txt`：所有场景共用的设计质量、视觉层级、排版、留白、配色和可实现性规则。

### To B
- `prompts/01_tob_application_ui.txt`：To B 产品内部界面，例如 SaaS、CRM、ERP、企业协作、数据分析、开发者工具、运营后台。
- `prompts/03_tob_landing_page.txt`：To B 产品营销网站，强调价值主张、业务成果、可信度、产品能力、集成与 Demo / Trial 转化。

### To C
- `prompts/02_toc_consumer_product_ui.txt`：To C 产品内部界面，例如电商、社交、内容、旅游、本地生活、娱乐、个人金融、生活方式和个人效率 App。
- `prompts/04_toc_landing_page.txt`：To C 产品营销网站，强调消费者需求、情绪价值、产品欲望、场景化体验、社会认同和购买 / 下载 / 注册转化。

### 前端实现
- `prompts/05_frontend_implementation.txt`：供代码模型使用，将视觉参考图还原成前端。
- `examples/prompt_composition_example.md`：四种模式的组合示例和动态上下文建议。

## 如何选择

| 需求 | 使用模式 |
|---|---|
| 企业后台、团队协作、CRM、ERP、数据工具 | To B Application UI |
| 面向个人的电商、社交、内容、生活服务 App | To C Consumer Product UI |
| 面向企业客户的产品官网、Demo 页面 | To B Landing Page |
| 面向消费者的产品官网、下载页、订阅页 | To C Landing Page |

注意：To B / To C 描述的是目标客户和产品购买 / 使用关系；Application / Landing Page 描述的是页面类型。先判断目标用户，再判断当前要生成的是产品内部页面还是营销页面。

## 推荐组合方式

### To B 应用内部页面

```text
[GLOBAL DESIGN FOUNDATION]
[TO B APPLICATION UI]
[PAGE CONTEXT]
```

### To C 应用内部页面

```text
[GLOBAL DESIGN FOUNDATION]
[TO C CONSUMER PRODUCT UI]
[PAGE CONTEXT]
```

### To B 营销落地页

```text
[GLOBAL DESIGN FOUNDATION]
[TO B LANDING PAGE]
[PAGE CONTEXT]
```

### To C 营销落地页

```text
[GLOBAL DESIGN FOUNDATION]
[TO C LANDING PAGE]
[PAGE CONTEXT]
```

## API 接入说明

如果直接调用 GPT-Image API，通常将选中的 Prompt 模块组合成最终 `prompt` 传入，而不是假设图像生成 API 一定支持独立的 system role。

如果你的系统有一个上游 LLM 负责理解需求并编写图片 Prompt，可以把 Global Design Foundation 和对应的 Design Mode 放进该 LLM 的 system instructions，再把具体页面信息作为动态上下文传入。

## 推荐动态上下文字段

按需传入，不必每次填满：

- `business_model`：B2B / B2C / hybrid
- `product_name`
- `product_category`
- `product_description`
- `target_audience`
- `buyer`：谁购买 / 决策
- `end_user`：谁实际使用
- `platform`：iOS / Android / Mobile Web / Desktop Web / Tablet
- `page_type`：application / landing_page
- `page_goal`
- `primary_user_action`
- `required_sections`
- `required_components`
- `brand_attributes`
- `brand_colors`
- `visual_direction`
- `reference_images`
- `canvas_aspect_ratio`
- `output_constraints`

## Hybrid 产品怎么处理

如果产品同时服务企业和个人用户（例如同时有消费者 App 和商家管理后台），不要只用一个笼统的 Hybrid Prompt。

按当前页面的主要使用者选择：
- 消费者使用的页面 → To C Prompt。
- 商家 / 企业员工 / 管理员使用的页面 → To B Prompt。
- 面向不同购买者的营销页面 → 按当前 Landing Page 的目标客户选择 To B 或 To C。

## 使用建议

1. 每次只选择一个主要 Design Mode，不要把 To B 和 To C 的规则混在同一张图里。
2. 明确平台和页面目标。移动端 App 不要默认生成桌面 Dashboard；桌面 Web App 也不要默认套用手机导航。
3. 尽量提供真实产品信息、目标用户、页面目标和必要内容。
4. 多页面需要保持一致时，保存首个满意页面作为视觉参考，并在后续生成时明确要求延续其设计语言。
5. 迭代时一次优先调整一个维度，例如排版、留白、颜色或组件细节。
6. 检查生成图中的文字、数据、评价、客户 Logo 和品牌元素；不要把模型生成的虚构内容当成真实信息。
