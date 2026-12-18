# Git Review

A floating Git review window for Herdr Desktop. Switch repositories, inspect staged and unstaged changes together, edit a line or restore one file without leaving the workspace.

![Git Review](preview.png)

## What you see

Use 90% of the window width and 88% of its height. A 42 px header shows the file count, PT/EN buttons, a full-file toggle and change totals. A 50 px strip holds project tabs. Above the code, 28 px rows group modified, created, deleted and conflicted files with counts, relative paths and a revert arrow. The flexible code pane has a number gutter, colored syntax, green additions and red deletions. A 36 px toolbar shows the path or editing controls.

## How it behaves

Open from the palette or Command Shift G. Start in the focused folder. Discover changed sibling projects and open spaces on the same machine. Tabs and groups respond to hover and click. Preserve collapsed groups per repository while open. Watch changes outside editing. Remember the language. Clicking a code line opens the complete local file with deleted lines kept as display context. Normal is blue, insert green and command yellow. Esc returns to normal. Save explicitly. A revert asks for confirmation and backs up the file and index content before restoring. Agent status has no effect on the panel.

## Built from

Use one window mod named `git-review` with `props().overlay`, no layout. Build with gpui-kit and gpui-base virtual lists. Use Herdr focused, panes, spaces, watchFolder, exec, theme, settings, shared, setShared, readTextFile, writeTextFile and closeOverlay. Run Git status in porcelain NUL mode and diff against HEAD with 15 context lines or full context. Use a POSIX shell for sibling discovery and Python 3 for file validation, snapshots and restore. No external art is needed.

## Watch out

Keep the installed folder name because the helper path depends on it. Register clicks on the virtual list. Use a window so Esc reaches the mod. Pass the asynchronous context to repaint after reading. Save against the original disk snapshot. Never serialize removed lines. Cap listings at 1,000 entries and text edits at 1 MiB. The normal, insert and command badges use #72B6FF, #51D697 and #F5BC51. Conflicted files have no revert action.

## Done when

Check the mod with Herdr. In a disposable Git repo verify project switching, group collapse, language selection and full context. Insert text, press Esc, undo, save and verify unchanged surrounding lines. Change a file externally and verify stale saves and restores are rejected. Verify that a confirmed restore affects only the selected file.
