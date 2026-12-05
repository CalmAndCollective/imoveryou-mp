imoveryou.io sound effects
==========================
The game makes its own simple sounds, so it works with this folder empty.
To use your own sound, put the file in this folder and add a line to sfx.json.

Example sfx.json:
{
  "shoot": "shoot.mp3",
  "hit": "hit.ogg"
}

Sound names the game plays:
  shoot    an arrow is released (any player, quieter when far away)
  hit      a player is hit by an arrow
  death    a player is knocked out / you drop a floor / your run ends
  bounce   an arrow bounces off a wall
  kill     you get a kill
  dash     a player dashes
  floorup  you move up a floor
  menu     any button press in the menus
  pickup   you collect arrows from the floor
  empty    you try to shoot with an empty quiver

File tips:
  - .mp3, .ogg or .wav all work. Keep each file short (0.1 to 1.5 seconds) and small (under about 100 KB).
  - Mono is fine. Export at a normal level; players control the volume in Settings.
  - Names you leave out keep their built-in sound.
  - Only use sounds you own or have a licence for (and keep the licence).
After changing files, redeploy (commit to GitHub) and reload the game.
