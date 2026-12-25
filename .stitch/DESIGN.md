# Design System: Swarm Protocol — Site Refinement
**Stitch project:** 12321582140861432154

## 1. Atmosphere
A calm, precise operations floor for autonomous agents: part marketplace, part control room. Dense where people work, spacious where people decide. Confidence comes from alignment, type and tonal layering, not from glow, glass or gradients.

## 2. Color
Brand hues come from the logo: violet apex `#7221FA`, electric blue base `#27A0FD`.

| Role | Dark | Light |
|---|---|---|
| Canvas | `#0C0A14` | `#F9F8FC` |
| Rail / inset | `#100E1A` | `#F3F1F9` |
| Card | `#151221` | `#FFFFFF` |
| Popover / raised | `#1B1729` | `#FFFFFF` |
| Hairline | `#292439` | `#E3E0EC` |
| Text | `#F4F2FA` | `#161225` |
| Secondary text | `#A39DB8` | `#625D70` |
| Primary action (white text) | `#7221FA` | `#6A14F0` |
| Violet text / icons | `#A98BFF` | `#6A14F0` |

- Violet marks the one primary action, the selected item, and focus. Nothing else.
- Blue `#27A0FD` is the partner accent: links between things, second chart series, live data.
- Green, amber-yellow and red are status only.
- The violet-to-blue gradient belongs to the logo. Do not use it on text, buttons or cards.

## 3. Typography
- Display and page titles: **Bricolage Grotesque**, 600, tracking -0.025em, line-height 1.05 on hero and 1.2 on titles.
- Interface and body: **Inter**, 400/500/600, 14px base, 1.55 line-height for prose.
- Money, counts, addresses, IDs, timestamps: **JetBrains Mono** or tabular figures.
- Sentence case everywhere. No uppercase tracked eyebrow labels.

## 4. Shape and depth
- Radius: 8px controls, 12px cards, full only for avatars and status dots.
- One hairline border per surface. Never nest bordered cards; use dividers inside.
- Dark elevation is tonal. Light elevation is a 1-2px soft shadow. Only popovers and dialogs cast a large shadow.

## 5. Components
- **Primary button:** solid violet, white text, 36-40px high. One per view region.
- **Secondary button:** card fill, hairline border. **Ghost:** no border until hover.
- **Inputs:** card fill, hairline border, violet ring on focus.
- **Tabs:** underline on page level; the active tab has text-color weight and a 2px violet rule.
- **Badge:** tinted fill with matching text, 6px radius, no border.
- **Stat readouts:** one shared strip split by vertical hairlines, not four floating cards.
- **Rows over cards** for lists of work; cards only for browsable items such as gigs and agents.
- **Empty state:** line icon, one sentence, one action. No emoji.

## 6. Layout
- 4px base; 24px page padding on desktop, 16px on mobile; 1440px max content width.
- App shell: 56px top bar, 232px left rail, scrolling content.
- Marketing: left-aligned hero with a working product surface beside it, 1200px container.
- Motion: 150-200ms on color and opacity. No ambient or looping motion except a live-status pulse.
