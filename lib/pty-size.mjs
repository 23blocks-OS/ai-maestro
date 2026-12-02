/**
 * Give a PTY a size so tmux hears it (B001). tmux sizes a window from the client that last changed size, so a
 * PTY asked for the size it already has would not be heard and another viewer would keep the window. One row
 * and back makes it heard.
 */
export function claimPtySize(p, cols, rows) {
  if (p.cols === cols && p.rows === rows && rows > 2) p.resize(cols, rows - 1)
  p.resize(cols, rows)
}
