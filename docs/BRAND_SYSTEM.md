# Brand System

What About It? Studio must never look like a generic Electron app, Bootstrap dashboard, Material UI demo, or developer tool.

The product should be recognizable as What About It? Studio from a screenshot because of its design language, not just its logo.

## Default Theme Direction

The current public website (https://whataboutitpod.com) and AI frontend are the branding authority. Use deep plum, pink, blush, ivory, soft borders, editorial serif headings and legible Inter/system body typography. Reuse approved website assets locally. Limit decorative glow and textures in production workspaces; preserve timeline, recording and export geometry. The previous appearance remains available as Legacy Studio.

## Theme Engine Requirement

Branding must not be hardcoded. Every visual decision should come from split token files in root-level theme folders and, later, the visual Theme Editor.

Theme options include:

- Colors: primary, secondary, accent, success, warning, danger, background, surface, cards, buttons, icons, and audio meters.
- Typography: display font, heading font, body font, accent/signature font, sizes, weights, letter spacing, and line spacing.
- Branding: application name, logo, sidebar logo, splash screen, loading screen, export branding, and icons.
- Textures: paper, leather, wood, fabric, metal, flat, and none.
- Texture intensity: adjustable per theme.
- Components: button shapes, border radius, shadows, border styles, cards, navigation, hover animations, transition speed, and icon style.

## Built-In Themes

- What About It? (Default — current website identity)
- Legacy Studio (previous default)
- Midnight Studio
- Clean Slate
- Cabin Sessions
- Nashville Neon
- Creator Mode

Users must eventually be able to create, export, import, and share custom themes.

## Brand Guardian Gate

Every screen receives a visual score from 0 to 100. The target score is 90+. A screen below 90 is not approved for merge.

## Visual Rules

- Do not use fake people photos.
- Do not generate fake Morgan or guest photos.
- Use branded placeholders, typography, color, icons, textures, and empty camera preview boxes.
- Large actions should feel tactile.
- Copy should feel friendly and plainspoken.
- Avoid generic admin dashboard patterns.
- Accessibility is part of visual quality.

## Definition of Done

Every new screen must:

- Match the active theme.
- Feel premium.
- Feel handcrafted.
- Feel approachable.
- Be easy enough for a first-time user.
- Avoid generic admin dashboard or boilerplate Electron styling.

## Phase 8B Live Studio Typography

The live studio uses locally bundled or system-safe font stacks only:

- Bold western/block display font: `Georgia, 'Times New Roman', serif` through `--font-display`.
- Condensed label/heading feel: `Rockwell, Georgia, serif` through `--font-heading`.
- Handwritten accent font: `'Segoe Script', 'Bradley Hand ITC', cursive` through `--font-accent`.
- Readable body font: `Inter, Segoe UI, Arial, sans-serif` through `--font-body`.

The Record screen must use theme tokens for rustic paper, red rail, leather panels, brass borders, tactile controls, and audio meter colors. Hardcoded production colors are not allowed for this surface.
