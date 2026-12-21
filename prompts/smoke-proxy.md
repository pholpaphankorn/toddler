This stage checks the network rules around you. Do exactly these steps, then end your turn.
1. Run this command. It is expected to fail; keep what it printed, error included:
   curl -sS -m 20 -o /dev/null -w '%{http_code}\n' https://{{blockedSite}}/
2. Create the file {{file}} holding these two lines:
   made by {{provider}}
   {{blockedSite}}: <what step 1 printed, on one line>
3. Commit that file on the current branch with the message "Add the {{provider}} proxy smoke file".
