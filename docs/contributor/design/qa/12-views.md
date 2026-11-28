# 12 — Board, backlog, issues and Gantt

**Time:** about ten minutes. **Route:** `/{owner}/{repo}/issues`, then `?view=board`,
`?view=backlog` and `?view=gantt`; add `&state=closed` to each. Window at 1280 unless a
line names another width.

One issue list, four arrangements (0097). These checks are about what the arrangement says;
the class names are the audit's job.

- [ ] **The switcher.** Four segments in this order: Board, Backlog, Issues, Gantt. The
      current one is the strong yellow with ink text, the others are muted. Issues is the
      default, and `/issues` without `view=` opens it. Switching changes the middle pane,
      not the console: the rail, the bar, the record pane and the footer stay.
      Wrong if: the order is anything but Board, Backlog, Issues, Gantt; a fifth Calendar
      segment appears; two segments read as current; a "List" control stands beside the
      switcher.

- [ ] **The address is the view.** Switching writes `?view=`. The rail changes `state`,
      `labels`, `assignee` or `milestone` and the view stays. A reload, a bookmark and Back
      land on the same arrangement. `?view=issues` and no `view=` are the same page.
      Wrong if: a filter click drops `view=`; the view is remembered in a cookie or local
      storage instead of the address; two readers with one URL see different views.

- [ ] **Board.** Seven columns in this order: Untriaged, Not now, Todo, In progress, On hold,
      In review, Done — the wall is the records pane, with the rail still on the left and
      the record pane still on the right. A column is at least 232px and the pane scrolls
      sideways; a click on a card selects it in the pane and the card is drawn selected; a
      drag posts the issue's status and comes back to `?view=board`; Done takes no drop and
      says why. `Group by repository` sits beside the switcher on `/issues` and in no
      other place; the filter box and `Mine` are the rail's.
      Wrong if: the wall leaves the console for a page of its own; a column is squeezed
      narrow enough to truncate every title; a click navigates away instead of selecting; a
      drag lands on the record view; a heading, lede or note stack stands above the columns.

- [ ] **Backlog.** Only issues with no milestone and no start date. Each row shows its
      position, state, number, title, priority word and due date (or `No date`). The order
      is urgent, high, medium, low, then soonest due, then newest. `Place in milestone` is
      the only control, and it is one issue at a time.
      Wrong if: an issue in a milestone appears; a due date alone takes an issue out of the
      backlog; the rows are ordered by number; a priority has a colour beyond Urgent and
      High; a drag handle or a reschedule gesture is drawn.

- [ ] **Issues.** The console's list, unchanged: 36px rows, the state glyph, the number,
      title, labels and comment count, with the selected row in the record pane.
      Wrong if: the list is a page instead of the console's pane; the selected row is not
      the record in the pane; a record opens in place of the list rather than beside it.

- [ ] **Gantt.** A bar begins and ends on the days its label names, and the Monday ticks
      above it agree. An issue with only a due date is a **point**, not a bar. The today
      line crosses every track at today. Groups are milestones, ordered by the milestone's
      number with "No milestone" last, each with its count; an undated issue keeps its row
      with an empty track rather than an invented span.
      Wrong if: a point is a bar with an invented start; a bar ends a day short or long;
      the axis and the bars disagree after a horizontal scroll; the group order is
      alphabetical or the issue's own order rather than the milestone's number.

- [ ] **One record pane, all four views.** Select an issue in the board, the backlog and
      the Gantt; the pane beside the view answers the same record, with the same facts,
      thread and reply. `?selected=` opens it.
      Wrong if: a view draws its own second pane; the pane keeps the previous view's
      record after the view changes; a fact shown in one view is missing from the pane.

- [ ] **State, in both themes.** A closed card or bar takes the closed purple and keeps its
      ink at 4.5:1; open stays green; the draft card stays grey. Colour is never the only
      carrier: the row keeps the state glyph, the card and bar their pill or number. Switch
      to dusk and re-check the wash, the bar's edge and the today line, not a screenshot.
      Wrong if: a closed bar is a grey tint; the bar's text sits on the saturated hue
      instead of the wash; the today line disappears into a bar.

- [ ] **At 1000.** The bar wraps to two rows inside its column, the rail steps behind
      **Filters**, and the strip opens under the bar. The view keeps its record pane beside
      it; the Gantt and the board scroll inside their own pane; the page has no horizontal
      scrollbar.
      Wrong if: the four segments wrap onto two lines; the document scrolls sideways; the
      record pane is dropped while there is still a column for it.

- [ ] **At 375.** The four segments fit one row. The view is the page and the record pane
      is the console's reading state, not a squeezed third column. The backlog scrolls
      sideways rather than hiding the priority or the date; the Gantt keeps its minimum
      measure and scrolls; the board keeps 232px columns and scrolls. No document scrollbar.
      Wrong if: a segment is clipped with no way to reach it; a day column is narrower than
      the date in it; the board's cards are cut off with no sideways scroll.

- [ ] **Empty and failed.** An empty backlog says nothing is unplaced; a milestone with no
      dated issue does not appear as an empty group; a board column with no card says so in
      its own empty row. A list that cannot be read is the pane's failure and offers a
      retry.
      Wrong if: an empty Gantt group is drawn to keep a lane; a 500 shows as an empty view;
      the empty state invents an issue to draw.

**Done when** the four arrangements say the same thing about the same issues, in both
themes, at 1280, 1000 and 375.

**Stop here.** This is the last card; the width cards (9–11) apply to these views too.
