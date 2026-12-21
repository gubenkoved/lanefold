# Lanefold

## UI graphics

- Never use Unicode characters, emoji, or punctuation as graphics. This includes
  arrows between labels, status icons, and symbols inserted with CSS `content`.
  Use an existing vector icon through `Icon` or a shared SVG with `currentColor`.
- Keep the data and the graphic separate. Pass both endpoints of a direction
  indicator to the component. Preserve literal text in Git data, user input,
  code, and command output.
- Express the meaning in words in accessible names and text-only surfaces.
  Hide decorative graphics from assistive technology.
- Check alignment and contrast in dark and light themes. With long labels in
  a narrow view, keep the graphic visible and the full text accessible.
