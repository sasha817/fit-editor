# FIT Editor — Wishlist / To-Do

Features planned for future implementation. Manually editing interval data was removed from the UI for now — it will be reintroduced when the design is ready.

---

## Manual Editing (was removed from UI)

The previous inline editing mode (editable `<select>` and `<input>` fields directly in the interval table) has been ripped out. It will be reimplemented properly when the UI is redesigned.

### What to rebuild:

- [ ] **Edit mode toggle** — a "Edit" button that switches the table into editable state
- [ ] **Editable fields per row:**
  - Interval type (`swim` / `pause`) — dropdown
  - Length in meters — numeric input
  - Stroke type — dropdown (freestyle, backstroke, breaststroke, butterfly, drill)
- [ ] **Save / Cancel buttons** — commit or discard changes
- [ ] **Visual indication** of edit mode (e.g., highlighted rows, different button colors)
- [ ] **Validation** — ensure edited values are sensible before saving

### Design notes:

- Should integrate with the upcoming UI redesign (see below)
- Consider a dedicated edit panel/modal rather than inline table editing
- May need backend support for persisting manual edits to the `.fit` file

---

## UI/UX Redesign

The current UI uses inline styles and has a dated look. Planned improvements:

- [ ] Replace inline styles with CSS Modules or Tailwind CSS
- [ ] Remove per-cell table borders — use subtle row separators instead
- [ ] Unify color palette (currently mixing Bootstrap 4 defaults)
- [ ] Replace `alert()` with inline error/toast notifications
- [ ] Replace `&nbsp;` spacing with flexbox `gap`
- [ ] Create reusable `Button` component with variants
- [ ] Proper spacing scale (4px/8px grid)
- [ ] Modern typography scale

---

## Backend / Feature Ideas

- [ ] Configurable drift thresholds via UI
- [ ] Manual selection of individual corrupt lengths for combined fixing
- [ ] Lap-level split/merge (different from length-level)
- [ ] Batch processing of multiple FIT files
- [ ] Export to other formats (TCX, GPX, etc.)
- [ ] Support for compressed timestamp headers in binary parser
- [ ] Developer fields support in binary patcher

---

## Nice to Have

- [ ] Dark mode toggle
- [ ] Keyboard shortcuts for common actions
- [ ] Undo/redo for edits
- [ ] Export history / recent files
- [ ] Shareable links to parsed data
