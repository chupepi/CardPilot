'use strict';
function createFixtureWeb() {
  const games = [
    [413150, 'Stardew Valley', 3, 12.6], [1145360, 'Hades', 2, 6.2], [1091500, 'Cyberpunk 2077', 4, 18.4],
    [1245620, 'ELDEN RING', 3, 9.1], [620, 'Portal 2', 1, 4.5], [367520, 'Hollow Knight', 4, 0.7],
    [1086940, 'Baldur’s Gate 3', 5, 0.3], [105600, 'Terraria', 0, 32.1]
  ].map(([appId, name, remaining, hours]) => ({ appId, name, remaining, hours }));
  return {
    steamId: null, setCookies() { this.steamId = '76561198000000000'; }, clear() { this.steamId = null; },
    async scan() { return { steamId: this.steamId, name: 'Test account', games: games.map(g => ({ ...g })) }; }
  };
}
module.exports = { createFixtureWeb };
