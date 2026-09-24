Install and use the approved text-only Stitch implementation reference.

1. Confirm branch `dev/frontend`.
2. Copy `stitch_reference.rb` to `agents/frontend/tools/stitch_reference.rb`.
3. Store the owner-approved raw Stitch HTML at:
   `views/stitch-approved/raw/stitch-all-screens.html`.
4. Run:
   `ruby agents/frontend/tools/stitch_reference.rb validate`
5. If validation succeeds, run:
   `ruby agents/frontend/tools/stitch_reference.rb all`
6. Preserve the raw export unchanged.
7. Treat generated `views/stitch-approved/screens/*.html` as visual/composition references only.
8. UI Structure, UI Specification and User Flow remain behavioral authority.
9. `design/DESIGN.md` remains shared production design authority.
10. Do not use Stitch MCP, Stitch website, screenshots, image inspection, Computer Use, or browser automation during normal frontend implementation.
11. Do not port prototype inline JavaScript or hardcoded mock/backend behavior directly.
12. Do not infer or edit Integration-owned shared contracts from the HTML.
13. Use:
    `ruby agents/frontend/tools/stitch_reference.rb context UI-XX`
    to load compact screen-specific implementation context.
14. Do not implement production React yet in this setup task.
15. Report validation result, normalized screen count, image-reference count, mapping warnings, and generated paths.
