'use strict';

const { load } = require('cheerio');
class SteamError extends Error {
  constructor(message, code = 'NETWORK') { super(message); this.code = code; }
}
function parseBadgePage(html) {
  const $ = load(html);
  if ($('#login_form, .newlogindialog_LoginForm, input[name="password"]').length || /g_steamID\s*=\s*["']0["']/.test(html)) {
    throw new SteamError('Сессия Steam истекла. Войдите снова.', 'AUTH');
  }
  // Public pages expose badges too. Require an authenticated page before trusting its counters.
  if (!$('#account_pulldown, .notification_count, #global_actions .user_avatar').length) {
    throw new SteamError('Steam не подтвердил вход. Войдите снова.', 'AUTH');
  }
  if (!$('.badges_sheet, .badge_row, .profile_xp_block, .profile_badges').length) {
    throw new SteamError('Структура страницы Steam изменилась. Очередь сохранена.', 'PARSE');
  }
  const games = [];
  $('.badge_row').each((_, el) => {
    const row = $(el);
    const link = row.find('a.badge_row_overlay').attr('href') || '';
    if (/[?&]border=1/.test(link)) return;
    const match = link.match(/\/gamecards\/(\d+)(?:\/|\?|$)/);
    if (!match) return; // Event badges have no game.
    const appId = Number(match[1]);
    if (!Number.isSafeInteger(appId) || appId <= 0 || appId > 0xffffffff) return;
    const raw = row.find('.progress_info_bold').first().text().trim();
    // A missing number is ambiguous; never turn a failed parse into "no cards left".
    const remaining = raw.match(/\d+/);
    const explicitlyEmpty = /^no card drops remaining\b/i.test(raw);
    if (!remaining && !explicitlyEmpty) throw new SteamError('Не удалось прочитать остаток карточек. Очередь сохранена.', 'PARSE');
    const title = row.find('.badge_title').clone();
    title.children().remove();
    const name = title.text().replace(/\s+/g, ' ').trim() || `Игра ${appId}`;
    const playtime = row.find('.badge_title_stats_playtime').text().match(/[\d.,]+/);
    const hoursText = playtime?.[0] || '0';
    const hours = Number(/,\d{3}(?:[,.]|$)/.test(hoursText) ? hoursText.replace(/,/g, '') : hoursText.replace(',', '.')) || 0;
    games.push({ appId, name, remaining: explicitlyEmpty ? 0 : Number(remaining[0]), hours });
  });
  let pages = 1;
  $('.pagelink').each((_, el) => {
    const p = Number(($(el).attr('href') || '').match(/[?&]p=(\d+)/)?.[1]);
    if (p > 0) pages = Math.max(pages, p);
  });
  if (pages > 200) throw new SteamError('Steam вернул слишком много страниц.', 'PARSE');
  const name = $('.actual_persona_name, .persona_name_text_content').first().text().trim() || 'Аккаунт Steam';
  return { games, pages, name };
}
module.exports = { parseBadgePage, SteamError };
