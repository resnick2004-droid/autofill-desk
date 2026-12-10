-- Read-only capture of real portal pages into the private corpus.
-- usage: osascript capture-pages.applescript <capture-page.js path> <out dir> <settle seconds> <url> [url…]
-- Opens each URL in a NEW background tab of the front Chrome window (the student's current tab stays
-- active), waits for it to settle, runs the read-only capture script, writes <out>/<n>.json, and
-- closes the tab. It never clicks or types.
on run argv
  set jsPath to item 1 of argv
  set outDir to item 2 of argv
  set settle to (item 3 of argv) as number
  set js to read POSIX file jsPath as «class utf8»
  set results to ""
  tell application "Google Chrome"
    set w to front window
    set prevIdx to active tab index of w
    repeat with k from 4 to (count of argv)
      set u to item k of argv
      set t to make new tab at end of tabs of w with properties {URL:u}
      set active tab index of w to prevIdx
      delay settle
      set payload to execute t javascript js
      close t
      set outPath to outDir & "/" & ((k - 3) as string) & ".json"
      set fh to open for access (POSIX file outPath) with write permission
      set eof of fh to 0
      write payload to fh as «class utf8»
      close access fh
      set results to results & outPath & linefeed
    end repeat
  end tell
  return results
end run
