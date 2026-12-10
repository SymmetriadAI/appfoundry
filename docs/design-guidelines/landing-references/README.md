# Landing page reference library

Open **工作台 → 设计库 → Landing Page 参考库** to search and open local design cards and screenshots. The CLI and the read-only `appfoundry_search_references` MCP tool use the same index.

```sh
npm run references -- sync --pages 4
npm run references -- status
npm run references -- search "开发者 工作流" --limit 8
npm run references -- search "editorial typography" --paired --json
npm run references -- show linear
```

Use `--source awesome`, `--source designtaste`, or `--source sqrap` to sync or search one provider. During a sync, `--pages` sets the number of successive Sqrap catalog pages to process in addition to checking its front page. The cursor persists between runs.

## What gets indexed

| Source | Evidence gathered |
| --- | --- |
| [Awesome Web Design References](https://github.com/jays0606/awesome-web-design-references) | Captures and editorial analysis from the pinned evidence directory. Cards include section order, mobile behavior, observed motion, and capture limits when supplied. |
| [DesignTaste](https://github.com/ethanplusai/designtaste) | Dated desktop captures with category, visual tags, source observations, and design lessons when supplied. |
| [Sqrap](https://www.sqrap.com/designs.md) | Public Home-page detail records and desktop thumbnails. Cards include industry, style, palette, section labels and editorial observations when supplied. |
| [design-inspo](https://github.com/pengsonal/design-inspo) | The bundled discovery links are available in the workbench. During rollout, the source repository returned HTTP 404. |

Each card records its original site, dated evidence, credited source, visual observations, tags, and the available views. The index weights brand, title, and tags above the editorial body. It expands common Chinese design terms to match English descriptions, filters by provider or desktop/mobile coverage, and collapses duplicate sites in search results.

The archive is a private SQLite database in `${APPFOUNDRY_HOME:-~/.appfoundry}/reference-library/catalog.sqlite`. Set `APPFOUNDRY_REFERENCE_HOME` to share a library between local services or to use a separate directory. SQLite FTS5 indexes the structured cards. Images are stored once per SHA-256. Successful updates publish a full card and its images in one transaction. Unchanged entries skip image downloads. Source removals clear the corresponding records and any unreferenced images. A temporary fetch failure leaves the last complete card available. `status` shows the last completed sync and any item failures.

## Keep the library current

Use Node.js 22.13 or later with SQLite FTS5 available. Run the first sync on a networked worker and leave the database on persistent storage. To copy the archive, use SQLite's backup mechanism or copy the file after the writer has exited and checkpointed.

On macOS, run `node bin/reference-schedule.mjs install` from a stable checkout to register a daily **03:15 local time** update. `node bin/reference-schedule.mjs status` checks registration. The scheduler uses an absolute checkout path and writes failures to `sync.log` beside the database. On Linux, schedule `node /absolute/checkout/bin/landing-references.mjs sync --pages 4` with cron or a systemd timer. Set the same `APPFOUNDRY_REFERENCE_HOME` for the scheduler, CLI, and worker when using a custom directory.

The source material remains attributed to its respective owners. The library supports design reference at generation time. Keep screenshots in private storage and follow the originating catalog's attribution and removal policy. [Awesome notices](https://github.com/jays0606/awesome-web-design-references/blob/main/THIRD-PARTY-NOTICES.md) · [DesignTaste content policy](https://github.com/ethanplusai/designtaste/blob/main/CONTENT_POLICY.md) · [Sqrap terms](https://www.sqrap.com/terms)

## How the worker uses it

The worker derives short queries from the product brief and sends a small ranked shortlist to the model. It selects two or three different websites, including at least one with full desktop and mobile evidence. The research session receives the selected images from local storage, then compares the observations with the current product. The run records search phrases, card revisions and image hashes in `selection.json` alongside `REFERENCE_STUDY.md`. [Production skill](../../../skills/landing-page-pipeline/SKILL.md)

A fresh installation includes a [starter index](CASES.md). For disconnected environments that use only the starter index, `npm run references -- --cache` can prewarm those captures before going offline.

## Browse section stories

Open the [story cards with their archived captures](STORIES.md). Use `npm run references -- search "产品演示 工作流" --story` or the workbench filter **有区块叙事分析**. Story cards record the visitor’s question, the visible product evidence, the reason for the next section, and verified links to other routes when available. They mark full and partial captures. Each profile in [story-profiles.json](story-profiles.json) applies to its recorded desktop image SHA-256. A new archive image automatically removes the old observations from search until the profile is checked against the new image. To add a profile, read the actual full scroll, record concrete visual cues, and cite dates and destinations for any route you verified.
