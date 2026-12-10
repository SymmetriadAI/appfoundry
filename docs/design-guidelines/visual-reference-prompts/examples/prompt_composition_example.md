# Prompt 组合示例

## A. To B SaaS — 项目工作区

```text
[GLOBAL DESIGN FOUNDATION]

[TO B APPLICATION UI]

[PAGE CONTEXT]

Product: Team workflow management platform
Business model: B2B
Buyer: Operations and department leaders
End users: Project managers and team members
Product category: B2B productivity
Platform: Desktop web application
Page: Project workspace
Primary user goal: Review project status and manage tasks.

Required elements:
- Workspace navigation
- Project title and actions
- Task list
- Assignees and due dates
- Progress summary
- Activity panel

Visual direction:
Precise, calm, information-rich, minimal.

Canvas:
Desktop 16:10 aspect ratio.

Output:
A single high-fidelity application screenshot.
```

## B. To C 电商 App — 商品详情页

```text
[GLOBAL DESIGN FOUNDATION]

[TO C CONSUMER PRODUCT UI]

[PAGE CONTEXT]

Product: Premium lifestyle shopping app
Business model: B2C
Target audience: Design-conscious urban consumers
Product category: E-commerce
Platform: iOS mobile app
Page: Product detail
Primary user goal: Understand the product and add it to cart.

Required elements:
- Product image gallery
- Product name and price
- Color / size selection
- Delivery information
- Product description
- Reviews section (use only supplied review data)
- Add-to-cart action
- Bottom navigation if appropriate

Brand attributes:
Premium, warm, contemporary, trustworthy.

Visual direction:
Editorial commerce, restrained typography, product photography-led.

Canvas:
Modern smartphone portrait viewport.

Output:
A single high-fidelity, production-ready mobile app screen.
```

## C. To B Landing Page — 企业 AI 产品

```text
[GLOBAL DESIGN FOUNDATION]

[TO B LANDING PAGE]

[PAGE CONTEXT]

Product: AI knowledge management platform
Business model: B2B
Target audience: Mid-market and enterprise teams
Buyer: CIO, Head of Operations, IT leaders
End users: Knowledge workers
Primary conversion goal: Book a demo

Core value:
Help teams find trusted internal knowledge and reduce repeated work.

Required sections:
- Navigation
- Hero with Book a Demo CTA
- Product workflow preview
- Business outcomes
- Key capabilities
- Integrations
- Security information (only supplied claims)
- Customer proof (only supplied proof)
- FAQ
- Final CTA

Brand attributes:
Trustworthy, intelligent, precise, modern.

Visual direction:
Premium enterprise, editorial, product-led.

Canvas:
Full-page desktop website screenshot.

Output:
A cohesive, high-fidelity B2B landing page.
```

## D. To C Landing Page — 消费级 App

```text
[GLOBAL DESIGN FOUNDATION]

[TO C LANDING PAGE]

[PAGE CONTEXT]

Product: Personal wellness and habit app
Business model: B2C
Target audience: Busy young professionals
Primary conversion goal: Download the app

Core value:
Make healthy daily routines feel achievable and rewarding.

Required sections:
- Navigation
- Hero with app download CTA
- App experience preview
- Key consumer benefits
- Everyday use cases
- Subscription overview
- FAQ
- Final download CTA

Brand attributes:
Warm, optimistic, calm, encouraging.

Visual direction:
Human-centered, editorial, soft but distinctive.

Canvas:
Full-page desktop website screenshot.

Output:
A cohesive, high-fidelity B2C landing page.
```

## 动态上下文字段建议

按需提供：

- `business_model`：B2B / B2C / hybrid
- `product_name`
- `product_category`
- `product_description`
- `target_audience`
- `buyer`
- `end_user`
- `platform`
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

## Hybrid 产品判断

如果同一个产品同时有消费者端和商家 / 企业端：
- 消费者 App 或个人用户页面 → To C Application UI。
- 商家后台、运营后台、企业工作区 → To B Application UI。
- 面向企业采购者的官网 → To B Landing Page。
- 面向消费者的下载 / 购买官网 → To C Landing Page。

不要仅按公司商业模式判断，要按当前页面的目标受众和页面任务判断。
