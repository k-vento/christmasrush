# Present Rush 

Multiplayer Christmas race. Everyone is a colored dot sliding down the same
mountain. Grab presents on the way, dodge the trees and rocks, and get to
the bottom. Most presents wins!

## Run it
    npm install
    cp .env.example .env      
    npm start                 # or: PORT=8033 npm start
Open http://localhost:8033  sign in with a first name + the shared password.

## Controls
- ← / → : steer
- Trees and rocks slow you down for a second

## Scoring
1 point per present. Each present can only be grabbed by one player (first come, first served).
If there's a tie, whoever reached the bottom first wins.
The first player to join is the host and clicks "Start race".

## Optional .env settings
MIN_PLAYERS (default 1), TRACK_LENGTH (default 20000), RACE_SECONDS (default 120)
