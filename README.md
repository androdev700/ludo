# Ludo Night

Classic Ludo for 2–4 friends, played in the browser against a server on your own computer. Same stack and
look as the poker table: Node + WebSockets, a Three.js board under a warm spotlight, no build step.

## Run

```bash
npm install
npm start
```

Open `http://localhost:3000`, enter a name and create a room (turn timer, and whether the game ends at the
first player home or plays on for every place). The waiting room shows the room code and join links.

- **Same Wi-Fi:** friends open the `http://<your-ip>:3000/?room=CODE` link shown in the waiting room.
  macOS may ask to allow incoming connections the first time.
- **Over the internet:** `npm run share` also opens an ngrok tunnel and shows its link in the waiting
  room. ngrok needs a one-time `ngrok config add-authtoken <token>`.

`PORT=4000 npm start` or `npm start -- --port 4000` changes the port.

## Rules

- Each player has four tokens in their yard. Roll a 6 to bring one out onto your start square.
- Tokens run clockwise once round the board, then up your own home column. Reaching home needs the
  exact count.
- Landing on an opponent sends every opponent token on that square back to its yard — except on safe
  squares: the four start squares and the four stars.
- You roll again after a 6, after a capture, and after bringing a token home. A third 6 in a row loses
  the turn.
- If only one move is possible (or every possible move is the same) it is played for you.
- "All places" plays on until one player is left; "First home" ends the game with the first player to get
  all four tokens home.

## How a room works

- Seats fill opposite corners first, so a two-player game is face to face. Your own yard is always drawn
  bottom-left.
- The host starts each game; afterwards the results stay up until the host taps **Play again**. Someone
  who joins during a game watches and plays from the next one.
- A turn that runs out of time is played automatically (roll, then the best-looking move). Missing two
  turns in a row, or going offline, marks a player away: they are auto-played straight away until they
  tap **Tap to play**. Refreshing the page or waking a phone restores the seat.
- A host who stays offline for 30 seconds hands the host role to a connected player, so the room never
  gets stuck waiting for someone to tap **Play again**.
- The room lives until the host closes it (menu → Close table) or the server stops. Everyone then gets
  the final standings (wins, games played, points). Rooms are held in memory only.

## Trying it alone

Add `?p=<anything>` to the URL to get a separate identity per tab, e.g. `/?p=a` and `/?p=b`.
`/dev-scene.html` is a playground for the 3D board without a server game.

## Keyboard

Space or Enter rolls; 1–4 moves that token when it is movable.

## Tests

```bash
npm test
npm run bots -- --players 4 --games 50 --seed 1
```

`npm test` covers the rules engine (including a seeded fuzz), the room layer and the per-player view.
`npm run bots` plays full games over real WebSockets and checks the invariants on every update.

## Layout

- `shared/` — wire protocol, board geometry, animation timings (used by server and browser)
- `server/engine/` — pure game rules
- `server/` — HTTP + WebSocket server, rooms, per-player views, ngrok tunnel
- `client/` — Three.js board (`js/scene/`), HUD, lobby, sound, and the director that sequences animations
  from server events
