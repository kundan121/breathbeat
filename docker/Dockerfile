# Dev container for Breathbeat code that does not need the camera:
# game logic, scoring, signal analysis, charts and unit tests.
# The live camera app runs on the Windows host as Electron (see README.md).
FROM node:24-bookworm-slim

ENV NODE_ENV=development \
    npm_config_fund=false \
    npm_config_audit=false \
    npm_config_update_notifier=false

WORKDIR /work/app

# Default: run the unit tests. Override with `docker compose run --rm dev bash`.
CMD ["node", "--test", "test/*.test.js"]
