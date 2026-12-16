/* =====================================================================
 *  BTS Stegen — data-lager (brygga mot Supabase)
 *
 *  Ersätter localStorage med en delad databas. Inkludera SÅHÄR i HTML,
 *  FÖRE övriga skript:
 *
 *    <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
 *    <script src="js/bts-data.js"></script>
 *
 *  Sen anropar sidorna window.BTS.* (alla funktioner är async).
 *  Nästa steg: byt ut localStorage-anropen i stegen/rapportera/admin
 *  mot dessa funktioner.
 * ===================================================================== */

// ── 1. KONFIG — fyll i från Supabase (Project Settings → API) ──────────
const SUPABASE_URL      = 'https://fueggdqtgmvldjbhcdfn.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_vZCnLnp41c29DFN7MLpYsQ_AUBnxJPy';  // publishable (browser-säker)

// ── 2. Klient ──────────────────────────────────────────────────────────
const _sb = (window.supabase && SUPABASE_URL !== 'DIN_PROJECT_URL')
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

function _assert() {
  if (!_sb) throw new Error('Supabase ej konfigurerad — fyll i URL och nyckel i js/bts-data.js');
}

const BTS = {
  ready() { return !!_sb; },

  // ── SPELARE ──────────────────────────────────────────────────────────
  async getPlayers() {
    _assert();
    // OBS: läser INTE pin-kolumnen (dold av säkerhetsskäl)
    const { data, error } = await _sb.from('players')
      .select('id,name,phone,born,photo_url,is_admin,active,hand,hometown,fav_shot,fav_surface,since_year,bio,wtn').order('name');
    if (error) throw error;
    return data;
  },

  // Ladda upp profilbild till Storage och returnera publik url
  async uploadAvatar(playerId, file) {
    _assert();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `player-${playerId}-${Date.now()}.${ext}`;
    const { error } = await _sb.storage.from('avatars').upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw error;
    return _sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
  },

  // Ladda upp valfri bild (t.ex. nyhetsbrev) och returnera publik url
  async uploadImage(file, folder = 'news') {
    _assert();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await _sb.storage.from('avatars').upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw error;
    return _sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
  },

  // Spara bild-url på spelaren (PIN-skyddat)
  async setPhoto(playerId, pin, url) {
    _assert();
    const { error } = await _sb.rpc('bts_set_photo', { p_player_id: playerId, p_pin: pin, p_url: url });
    if (error) throw error;
  },

  // Spara hela den delade spelarprofilen (PIN-skyddat). Fälten är publika.
  async setProfile(playerId, pin, { born, hand, hometown, favShot, favSurface, since, bio, wtn } = {}) {
    _assert();
    const { error } = await _sb.rpc('bts_set_profile', {
      p_player_id: playerId, p_pin: pin,
      p_born: born || '', p_hand: hand || '', p_hometown: hometown || '',
      p_fav_shot: favShot || '', p_fav_surface: favSurface || '',
      p_since: since || '', p_bio: bio || '', p_wtn: wtn || '',
    });
    if (error) throw error;
  },

  // Verifiera spelarens PIN (server-side, exponerar inte koden)
  async verifyPin(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_check_pin', { p_player_id: playerId, p_pin: pin });
    if (error) throw error;
    return data === true;
  },

  // Byt PIN (kräver gamla)
  async setPin(playerId, oldPin, newPin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_set_pin', { p_player_id: playerId, p_old_pin: oldPin, p_new_pin: newPin });
    if (error) throw error;
    return data === true;
  },

  // ── TÄVLINGAR (stegar/säsonger) ──────────────────────────────────────
  async getCompetitions() {
    _assert();
    const { data, error } = await _sb.from('competitions').select('*').order('start_date');
    if (error) throw error;
    return data;
  },

  async getActiveCompetition() {
    _assert();
    const today = new Date().toISOString().slice(0, 10);
    const comps = await this.getCompetitions();
    return comps.find(c => c.active)
        || comps.find(c => c.start_date <= today && today <= c.end_date)
        || comps[comps.length - 1];
  },

  // ── STEGE (ordnad lista) ──────────────────────────────────────────────
  // Returnerar [{ position, player_id, player: {id,name,...} }, ...]
  async getLadder(competitionId) {
    _assert();
    const { data, error } = await _sb
      .from('ladder_positions')
      .select('position, player_id, player:players(id,name,phone,born,photo_url,is_admin,active,hand,hometown,fav_shot,fav_surface,since_year,bio)')  /* photo_url för avatarer */
      .eq('competition_id', competitionId)
      .order('position');
    if (error) throw error;
    return data;
  },

  // ── MATCHER ───────────────────────────────────────────────────────────
  async getMatches(competitionId, round) {
    _assert();
    let q = _sb.from('matches').select('*').eq('competition_id', competitionId);
    if (round != null) q = q.eq('round', round);
    const { data, error } = await q.order('pos_a', { nullsFirst: false });
    if (error) throw error;
    return data;
  },

  // En spelare rapporterar ett resultat → status 'reported'.
  // Motståndaren bekräftar sedan via confirmMatch().
  async reportMatch({ competitionId, round, playerAId, playerBId, posA, posB,
                      winnerId, sets = [], wo = false, score, reporterId, playDate }) {
    _assert();
    const row = {
      competition_id: competitionId, round,
      player_a_id: playerAId, player_b_id: playerBId,
      pos_a: posA ?? null, pos_b: posB ?? null,
      winner_id: winnerId, sets, wo,
      score: score ?? (wo ? 'w.o.' : sets.map(s => `${s.a}-${s.b}`).join(' ')),
      status: 'reported', reporter_id: reporterId, play_date: playDate ?? null,
    };
    // Uppdatera om matchen redan finns (samma tävling/omgång/spelare), annars skapa.
    const { data, error } = await _sb.from('matches').insert(row).select().single();
    if (error) throw error;
    return data;
  },

  // Rapportera resultat på en befintlig match (PIN-skyddat serveranrop).
  async reportResult(matchId, { playerId, pin, winnerId, sets = [], wo = false, score, retiredBy = null, note = null }) {
    _assert();
    const { error } = await _sb.rpc('bts_report_result', {
      p_match_id: matchId, p_player_id: playerId, p_pin: pin,
      p_winner_id: winnerId, p_sets: sets, p_wo: wo,
      p_score: score ?? (wo ? 'w.o.' : retiredBy ? (sets.map(s => `${s.a}-${s.b}`).join(' ') + ' RET') : sets.map(s => `${s.a}-${s.b}`).join(' ')),
      p_retired_by: retiredBy, p_note: note,
    });
    if (error) throw error;
  },

  // Ångra en rapport → tillbaka till 'scheduled' (PIN-skyddat).
  async unreportMatch(matchId, { playerId, pin }) {
    _assert();
    const { error } = await _sb.rpc('bts_unreport', { p_match_id: matchId, p_player_id: playerId, p_pin: pin });
    if (error) throw error;
  },

  // Markera (eller ångra) "spelas senare" på en match, ev. med planerat datum (PIN-skyddat)
  async setDeferred(matchId, playerId, pin, deferred, plannedDate) {
    _assert();
    const { error } = await _sb.rpc('bts_set_deferred', {
      p_match_id: matchId, p_player_id: playerId, p_pin: pin,
      p_deferred: deferred, p_planned: plannedDate || null });
    if (error) throw error;
  },

  // Admin markerar "spelas senare" (lösenordsskyddat)
  async adminSetDeferred(adminPw, matchId, deferred, plannedDate) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_set_deferred', {
      p_admin_pw: adminPw, p_match_id: matchId, p_deferred: deferred, p_planned: plannedDate || null });
    if (error) throw error;
  },

  // Motståndaren bekräftar (true) eller bestrider (false) (PIN-skyddat).
  async confirmMatch(matchId, { playerId, pin, agree }) {
    _assert();
    const { error } = await _sb.rpc('bts_confirm_match', {
      p_match_id: matchId, p_player_id: playerId, p_pin: pin, p_agree: agree,
    });
    if (error) throw error;
  },

  // ── ADMIN (lösenordsskyddat) ──────────────────────────────────────
  async adminSaveResult(adminPw, { matchId = null, competitionId, round, posA, posB,
                                   playerAId, playerBId, winnerId, sets = [], wo = false, score,
                                   retiredBy = null, note = null }) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_save_result', {
      p_admin_pw: adminPw, p_match_id: matchId, p_comp: competitionId, p_round: round,
      p_pos_a: posA ?? null, p_pos_b: posB ?? null, p_player_a: playerAId ?? null, p_player_b: playerBId ?? null,
      p_winner_id: winnerId, p_sets: sets, p_wo: wo,
      p_score: score ?? (wo ? 'w.o.' : retiredBy ? (sets.map(s => `${s.a}-${s.b}`).join(' ') + ' RET') : sets.map(s => `${s.a}-${s.b}`).join(' ')),
      p_retired_by: retiredBy, p_note: note,
    });
    if (error) throw error;
    return data;
  },

  // Verifiera adminlösenord server-side (exponerar det inte i koden)
  async adminCheck(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_check', { p_admin_pw: adminPw });
    if (error) throw error;
    return data === true;
  },

  async adminPublishRound(adminPw, competitionId, round) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_publish_round', {
      p_admin_pw: adminPw, p_comp: competitionId, p_round: round,
    });
    if (error) throw error;
  },

  // ── TVÅSTEGS OMGÅNGS-FLÖDE (avsluta → justera → generera) + backa ──
  // Steg 1: avsluta omgång (snapshot + omflyttning, ingen ny omgång)
  async adminCloseRound(adminPw, competitionId, round) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_close_round', { p_admin_pw: adminPw, p_comp: competitionId, p_round: round });
    if (error) throw error;
  },
  // Steg 2: sätt ny ordning (playerIds i önskad ordning, HELA stegen)
  async adminSetPositions(adminPw, competitionId, playerIds) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_set_positions', { p_admin_pw: adminPw, p_comp: competitionId, p_player_ids: playerIds });
    if (error) throw error;
  },
  // Redigera en spelares namn/telefon (gäller överallt)
  async adminUpdatePlayer(adminPw, playerId, name, phone) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_update_player', { p_admin_pw: adminPw, p_player_id: playerId, p_name: name, p_phone: phone || '' });
    if (error) throw error;
  },
  // Ta bort spelare ur EN steges ranking (behåll spelare + historik)
  async adminRemoveFromLadder(adminPw, competitionId, playerId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_remove_from_ladder', { p_admin_pw: adminPw, p_comp: competitionId, p_player_id: playerId });
    if (error) throw error;
  },

  // ── ÖPPEN OMRÖSTNING (anonym, en röst per enhet) ─────────────────────
  async voteAnon(pollKey, choice, name) {
    _assert();
    const { data, error } = await _sb.rpc('bts_vote_anon', { p_poll_key: pollKey, p_choice: choice, p_name: name || '' });
    if (error) throw error;
    return data; // röstens id (spara i webbläsaren)
  },
  async adminListVotes(adminPw, pollKey) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_list_votes', { p_admin_pw: adminPw, p_poll_key: pollKey });
    if (error) throw error;
    return data || [];
  },
  async updateVoteAnon(id, pollKey, choice) {
    _assert();
    const { error } = await _sb.rpc('bts_update_vote_anon', { p_id: id, p_poll_key: pollKey, p_choice: choice });
    if (error) throw error;
  },
  async pollResults(pollKey) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_results', { p_poll_key: pollKey });
    if (error) throw error;
    return data || []; // [{choice, antal}]
  },
  // "Vill vara med oavsett format"-intresse
  async registerInterest(name, contact) {
    _assert();
    const { data, error } = await _sb.rpc('bts_register_interest', { p_name: name, p_contact: contact || '' });
    if (error) throw error;
    return data;
  },
  async interestCount() {
    _assert();
    const { data, error } = await _sb.rpc('bts_interest_count');
    if (error) throw error;
    return Number(data) || 0;
  },
  async adminListInterest(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_list_interest', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  // ── Kickoff/avslutning 23 aug: öppen anmälan (tennis/middag/båda) ──
  async kickoffSignup(name, contact, attend, guests, note) {
    _assert();
    const { data, error } = await _sb.rpc('bts_kickoff_signup', {
      p_name: name, p_contact: contact || '', p_attend: attend, p_guests: Number(guests) || 1, p_note: note || '' });
    if (error) throw error;
    return data;
  },
  async kickoffUpdate(id, name, contact, attend, guests, note) {
    _assert();
    const { error } = await _sb.rpc('bts_kickoff_update', {
      p_id: id, p_name: name, p_contact: contact || '', p_attend: attend, p_guests: Number(guests) || 1, p_note: note || '' });
    if (error) throw error;
  },
  async kickoffCancel(id) {
    _assert();
    const { error } = await _sb.rpc('bts_kickoff_cancel', { p_id: id });
    if (error) throw error;
  },
  async kickoffSummary() {
    _assert();
    const { data, error } = await _sb.rpc('bts_kickoff_summary');
    if (error) throw error;
    return data || { total: 0, tennis: 0, middag: 0, gaster: 0 };
  },
  async guestCount() {
    _assert();
    const { data, error } = await _sb.rpc('bts_guest_count');
    if (error) throw error;
    return Number(data) || 0;
  },
  async scMaillistCount() {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_maillist_count');
    if (error) throw error;
    return Number(data) || 0;
  },
  async kickoffPublicList() {
    _assert();
    const { data, error } = await _sb.rpc('bts_kickoff_public_list');
    if (error) throw error;
    return data || [];
  },
  async kickoffAdminList(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_kickoff_admin_list', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  // Steg 3: generera nästa omgångs matcher (grannar möts) + sätt current_round
  async adminGenerateRound(adminPw, competitionId, round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_generate_round', { p_admin_pw: adminPw, p_comp: competitionId, p_round: round });
    if (error) throw error;
    return data; // antal matcher skapade
  },
  // Backa: återställ placeringar från snapshot + ta bort genererad ny omgång
  async adminUndoRound(adminPw, competitionId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_undo_round', { p_admin_pw: adminPw, p_comp: competitionId });
    if (error) throw error;
  },
  // Markera en säsong som avslutad/återöppnad (visar vinnaren på stegen)
  async adminFinishSeason(adminPw, comp, finished) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_finish_season', { p_admin_pw: adminPw, p_comp: comp, p_finished: finished });
    if (error) throw error;
  },
  // Avsluta säsong: arkivera gamla + skapa ny med ärvd ordning (ingen omgång 1 än)
  async adminCloseSeason(adminPw, oldComp, { id, name, short, start, end } = {}) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_close_season', {
      p_admin_pw: adminPw, p_old_comp: oldComp,
      p_id: id, p_name: name, p_short: short || '',
      p_start: start || null, p_end: end || null,
    });
    if (error) throw error;
  },

  // Nollställ en omgångs resultat → matcherna blir 'scheduled' igen
  async adminResetRound(adminPw, competitionId, round) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_reset_round', {
      p_admin_pw: adminPw, p_comp: competitionId, p_round: round,
    });
    if (error) throw error;
  },

  // Admin bekräftar ett rapporterat/bestritt resultat åt spelarna → 'confirmed'
  async adminConfirmMatch(adminPw, matchId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_confirm_match', {
      p_admin_pw: adminPw, p_match_id: matchId,
    });
    if (error) throw error;
  },

  // Nollställ EN match → tillbaka till 'scheduled'
  async adminResetMatch(adminPw, matchId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_reset_match', {
      p_admin_pw: adminPw, p_match_id: matchId,
    });
    if (error) throw error;
  },

  // ── SOMMARSTEGE: veckoanmälan ─────────────────────────────────────────
  async getSignups(competitionId, playDate) {
    _assert();
    const { data, error } = await _sb.from('dropin_signups')
      .select('*, player:players(id,name,phone,born,photo_url,is_admin,active)')
      .eq('competition_id', competitionId).eq('play_date', playDate);
    if (error) throw error;
    return data;
  },

  // Anmäl dig (PIN-skyddat)
  async addSignup(competitionId, playDate, playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_signup', {
      p_player_id: playerId, p_pin: pin, p_comp: competitionId, p_play_date: playDate });
    if (error) throw error;
  },

  // Admin anmäler en spelare till en speldag (utan PIN)
  async adminAddSignup(adminPw, competitionId, playDate, playerId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_add_signup', {
      p_admin_pw: adminPw, p_comp: competitionId, p_play_date: playDate, p_player_id: playerId });
    if (error) throw error;
  },

  // Admin avanmäler en spelare från en speldag
  async adminRemoveSignup(adminPw, competitionId, playDate, playerId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_remove_signup', {
      p_admin_pw: adminPw, p_comp: competitionId, p_play_date: playDate, p_player_id: playerId });
    if (error) throw error;
  },

  // Avanmäl dig (PIN-skyddat)
  async removeSignup(competitionId, playDate, playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_unsignup', {
      p_player_id: playerId, p_pin: pin, p_comp: competitionId, p_play_date: playDate });
    if (error) throw error;
  },

  // Spelare sparar sin mejladress (PIN-skyddat)
  async setEmail(playerId, pin, email) {
    _assert();
    const { error } = await _sb.rpc('bts_set_email', { p_player_id: playerId, p_pin: pin, p_email: email || '' });
    if (error) throw error;
  },
  // Spelare uppdaterar sitt eget mobilnummer (PIN-skyddat)
  async setPhone(playerId, pin, phone) {
    _assert();
    const { error } = await _sb.rpc('bts_set_phone', { p_player_id: playerId, p_pin: pin, p_phone: phone || '' });
    if (error) throw error;
  },

  // Spelare läser sin egen mejladress (PIN-skyddat, hålls privat)
  async getEmail(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_get_email', { p_player_id: playerId, p_pin: pin });
    if (error) throw error;
    return data || '';
  },

  // Intresseanmälan (vem som helst) — skapar en förfrågan admin får godkänna
  async requestJoin(competitionId, name, phone, email) {
    _assert();
    const { error } = await _sb.rpc('bts_request_join', { p_comp: competitionId, p_name: name, p_phone: phone || '', p_email: email || '' });
    if (error) throw error;
  },
  async adminListJoins(adminPw, competitionId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_list_joins', { p_admin_pw: adminPw, p_comp: competitionId });
    if (error) throw error;
    return data || [];
  },
  // Alla väntande anmälningar oavsett tävling (för admins samlade vy)
  async adminListJoinsAll(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_list_joins_all', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  async adminApproveJoin(adminPw, requestId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_approve_join', { p_admin_pw: adminPw, p_request_id: requestId });
    if (error) throw error;
    return data;
  },
  async adminRejectJoin(adminPw, requestId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_reject_join', { p_admin_pw: adminPw, p_request_id: requestId });
    if (error) throw error;
  },
  // ── HÖSTSTEGE (en anmälan till hela höstsäsongen) ──
  async hostRoster() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_roster');
    if (error) throw error;
    return data || [];
  },
  async hostJoin(playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_host_join', { p_player_id: playerId, p_pin: pin || '' });
    if (error) throw error;
  },
  // Personligt betalningsunderlag (Sommarstegen) via token
  async underlagGet(token) {
    _assert();
    const { data, error } = await _sb.rpc('bts_underlag_card', { p_token: token });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  // Spelaren markerar själv "jag har betalat"
  async underlagMarkPaid(token) {
    _assert();
    const { data, error } = await _sb.rpc('bts_underlag_mark_paid', { p_token: token });
    if (error) throw error;
    return data === true;
  },
  // Publik statustavla (bara namn + betald-status)
  async underlagBoard(season) {
    _assert();
    const { data, error } = await _sb.rpc('bts_underlag_board_s', { p_season: season || 'sommar2026' });
    if (error) throw error;
    return data || [];
  },
  // Kontoret: hela listan med betalstatus (öppen länk med hemlig nyckel)
  async underlagOffice(key, season) {
    _assert();
    const { data, error } = await _sb.rpc('bts_underlag_office_list', { p_key: key, p_season: season || null });
    if (error) throw error;
    return data || [];
  },
  // Kontoret: bocka av bekräftad betalning
  async underlagOfficeSetPaid(key, token, paid) {
    _assert();
    const { error } = await _sb.rpc('bts_underlag_office_set_paid', { p_key: key, p_token: token, p_paid: paid });
    if (error) throw error;
  },
  // Ny spelare: skapa profil + hamna direkt bland höststegens anmälda (utan godkännande)
  async hostSignup(name, phone, email, pin, division) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_signup', {
      p_name: name, p_phone: phone, p_email: email, p_pin: pin || null, p_division: division || null,
    });
    if (error) throw error;
    return data;
  },
  async hostProfileGaps(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_profile_gaps', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  async hostWaitlist() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_waitlist');
    if (error) throw error;
    return data || [];
  },
  async hostNewSignupNotify(playerId) {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_new_signup', playerId }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  // ── HÖSTSTEGE POOLSPEL ───────────────────────────────────────────────
  async hostPoolInfo() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pool_info');
    if (error) throw error;
    return (data && data[0]) || { current_round: 1, name_h: 'Båstad Stegen Herr', name_d: 'Båstad Stegen Dam' };
  },
  async hostPoolStandings(round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pool_standings_all', { p_round: round });
    if (error) throw error;
    return data || [];
  },
  async hostPoolMatches(round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pool_matches', { p_round: round });
    if (error) throw error;
    return data || [];
  },
  async hostPoolProfiles(round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pool_profiles', { p_round: round });
    if (error) throw error;
    return data || [];
  },
  async hostActive() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_active');
    if (error) throw error;
    return (data && data[0]) || { round: 1, week: 1 };
  },
  async hostConfirm(playerId, pin, playing) {
    _assert();
    const { error } = await _sb.rpc('bts_host_confirm', { p_player_id: playerId, p_pin: pin || '', p_playing: playing });
    if (error) throw error;
  },
  async hostReminderCount(adminPw, target, channel) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_reminder_count', { p_admin_pw: adminPw, p_target: target, p_channel: channel });
    if (error) throw error;
    return data || 0;
  },
  async hostAttendance(round, week) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_attendance', { p_round: round, p_week: week });
    if (error) throw error;
    return data || [];
  },
  async hostSetWeek(adminPw, week) {
    _assert();
    const { error } = await _sb.rpc('bts_host_set_week', { p_admin_pw: adminPw, p_week: week });
    if (error) throw error;
  },
  async hostSetWeekNote(adminPw, note) {
    _assert();
    const { error } = await _sb.rpc('bts_host_set_weeknote', { p_admin_pw: adminPw, p_note: note || '' });
    if (error) throw error;
  },
  async hostReminder(adminPw, template, target, opts) {
    opts = opts || {};
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_reminder', adminPw, template, target, channel: opts.channel || 'auto', onlyPlayerId: opts.onlyPlayerId || null, customText: opts.customText || '', test: !!opts.test, testPhone: opts.testPhone || '', testEmail: opts.testEmail || '' }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  // ── w.o. (walkover): en spelare lägger in, motståndaren får mejl ──
  async woReport(matchId, playerId, pin, winnerId) {
    _assert();
    const { error } = await _sb.rpc('bts_wo_report', {
      p_match_id: matchId, p_player_id: playerId, p_pin: pin || '', p_winner_id: winnerId });
    if (error) throw error;
  },
  // ── Spelpoolen (söndag): för den vars motståndare lämnat återbud ──
  async poolList() {
    _assert();
    const { data, error } = await _sb.rpc('bts_pool_list');
    if (error) throw error;
    return data || [];
  },
  async poolStatus(playerId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_pool_status', { p_player_id: playerId });
    if (error) throw error;
    return (data && data[0]) || { eligible: false, in_pool: false, antal: 0, motstandare: null };
  },
  async poolSet(playerId, pin, inPool, note) {
    _assert();
    const { error } = await _sb.rpc('bts_pool_set', {
      p_player_id: playerId, p_pin: pin || '', p_in: !!inPool, p_note: note || null });
    if (error) throw error;
  },
  // Mejl ut ur poolen (aldrig SMS — det kostar pengar i det här projektet)
  async poolMail(payload) {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/pool-mail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify(payload),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async hostCantNotify(playerId, pin, week, matchId, bana) {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_cant', playerId, pin: pin || '', week: week || null, matchId: matchId || null, bana: bana || null }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async hostReschedule(matchId, note, playerId, pin) {
    // 1) skriv den nya tiden på matchen (PIN-skyddat, bara matchens spelare)
    await this.hostPoolDefer(matchId, note, playerId, pin);
    // 2) meddela motståndaren + klubben
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_reschedule', matchId, note: note || '', playerId, pin: pin || '' }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async hostPlayerStats(playerId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_player_stats', { p_player_id: playerId });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async hostPlayerGem(playerId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_player_gem', { p_player_id: playerId });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async hostTrophies() {
    _assert();
    const { data, error } = await _sb.rpc('bts_trophies');
    if (error) throw error;
    return data || [];
  },
  async hostPlayerStatsAll() {
    _assert();
    const { data, error } = await _sb.rpc('bts_player_stats_all');
    if (error) throw error;
    return data || [];
  },
  async hostPlayerFeed(playerId, limit) {
    _assert();
    const { data, error } = await _sb.rpc('bts_player_feed', { p_player_id: playerId, p_limit: limit || 10 });
    if (error) throw error;
    return data || [];
  },
  async hostMatchThread(matchId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_match_thread', { p_match_id: matchId });
    if (error) throw error;
    return data || [];
  },
  async hostPlayerMatches(playerId, limit) {
    _assert();
    const { data, error } = await _sb.rpc('bts_player_matches', { p_player_id: playerId, p_limit: limit || 8 });
    if (error) throw error;
    return data || [];
  },
  // ── Vårstegen 2027: anmälan ──
  async varGet(token) {
    _assert();
    const { data, error } = await _sb.rpc('bts_var_get', { p_token: token });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async varSvara(token, svar, kommentar) {
    _assert();
    const { error } = await _sb.rpc('bts_var_svara', { p_token: token, p_svar: svar, p_kommentar: kommentar || null });
    if (error) throw error;
  },
  async varNy(name, phone, email, division, kommentar) {
    _assert();
    const { data, error } = await _sb.rpc('bts_var_ny', { p_name: name, p_phone: phone, p_email: email, p_division: division, p_kommentar: kommentar || null });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async varInbjudenSvara(token, svar, division, kommentar) {
    _assert();
    const { data, error } = await _sb.rpc('bts_var_inbjuden_svara', { p_token: token, p_svar: svar, p_division: division || null, p_kommentar: kommentar || null });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async varAdmin(key) {
    _assert();
    const { data, error } = await _sb.rpc('bts_var_admin', { p_key: key });
    if (error) throw error;
    return data || [];
  },
  async hostStaff() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_staff');
    if (error) throw error;
    return data || [];
  },
  async hostContact(viewerId, pin, targetId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_contact', { p_viewer_id: viewerId, p_pin: pin || '', p_target_id: targetId });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async hostMatchInfo(adminPw, opts) {
    opts = opts || {};
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_matchinfo', adminPw, test: !!opts.test, testPhone: opts.testPhone || '', testEmail: opts.testEmail || '' }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async hostCommentsRound(round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_comments_round', { p_round: round });
    if (error) throw error;
    return data || [];
  },
  async hostMatchComments(matchId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_match_comments', { p_match_id: matchId });
    if (error) throw error;
    return data || [];
  },
  async hostReactionsRound(round) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_reactions_round', { p_round: round });
    if (error) throw error;
    return data || [];
  },
  async hostReact(commentId, emoji, playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_react', { p_comment_id: commentId, p_player_id: playerId, p_pin: pin || '', p_emoji: emoji });
    if (error) throw error;
    return data; // 'added' | 'removed'
  },
  async hostAddComment(matchId, body, playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_host_match_comment', { p_match_id: matchId, p_player_id: playerId, p_pin: pin || '', p_body: body });
    if (error) throw error;
    // meddela motståndaren (blockerar inte)
    fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({ mode: 'host_comment_notify', matchId, playerId, pin: pin || '', body }),
    }).catch(()=>{});
  },
  // ── Spelförfrågan (fristående, token i länken) ──────────────────────
  async pollCard(token) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_card', { p_token: token });
    if (error) throw error;
    return data;
  },
  // Aktuell, utskickad spelförfrågan för en inloggad spelare (null = ingen).
  async pollAktuell(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_aktuell', { p_player_id: playerId, p_pin: pin });
    if (error) throw error;
    return data;
  },
  // Svara på spelförfrågan direkt från matchsidan, inloggad med PIN.
  async pollSvaraPin(playerId, pin, pollKey, svar, onskemal) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_svara_pin', {
      p_player_id: playerId, p_pin: pin, p_poll_key: pollKey,
      p_svar: svar, p_onskemal: onskemal || '' });
    if (error) throw error;
    return data;
  },
  // Stämplas när utskicket körts skarpt – först då syns rutan på sajten.
  async pollMarkeraUtskickad(adminPw, poll) {
    _assert();
    const { error } = await _sb.rpc('bts_poll_markera_utskickad', { p_admin_pw: adminPw, p_poll: poll });
    if (error) throw error;
    return true;
  },
  async pollSvara(token, svar, onskemal) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_svara', { p_token: token, p_svar: svar, p_onskemal: onskemal || '' });
    if (error) throw error;
    return data;
  },
  async underlagPaminnelse(o) {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({
        mode: 'underlag_paminnelse',
        adminPw: o.adminPw,
        season: o.season || 'host2026',
        skipTokens: o.skipTokens || [],
        onlyTokens: o.onlyTokens || [],
        intro: o.intro || '',
        channel: o.channel || 'mail',
        dryRun: !!o.dryRun,
      }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async pollInvite(o) {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY, 'apikey': SUPABASE_ANON_KEY },
      body: JSON.stringify({
        mode: 'poll_invite',
        adminPw: o.adminPw,
        poll: o.poll || 'sondag1nov',
        channel: o.channel || 'mail',
        only: o.only || 'alla',
        reminder: !!o.reminder,
        dryRun: !!o.dryRun,
      }),
    });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { error: t }; }
    if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  },
  async pollListaV2(key, poll) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_lista_v2', { p_key: key, p_poll: poll || 'sondag1nov' });
    if (error) throw error;
    return data || [];
  },
  async pollLista(key, poll) {
    _assert();
    const { data, error } = await _sb.rpc('bts_poll_lista', { p_key: key, p_poll: poll || 'omg2' });
    if (error) throw error;
    return data || [];
  },
  async hostPopup() {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_popup');
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async varMitt(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_var_mitt', { p_player_id: playerId, p_pin: pin || '' });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async hostPinOk(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pin_ok', { p_player_id: playerId, p_pin: pin || '' });
    if (error) throw error;
    return data === true;
  },
  async hostPoolReport(matchId, gamesA, gamesB, comment, playerId, pin, score, sets, winnerId) {
    _assert();
    const { error } = await _sb.rpc('bts_host_pool_report', {
      p_match_id: matchId, p_games_a: gamesA, p_games_b: gamesB, p_comment: comment || null,
      p_player_id: playerId, p_pin: pin || '',
      p_score: score || null, p_sets: sets || null, p_winner_id: winnerId || null,
    });
    if (error) throw error;
  },
  async hostOpenNext(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_open_next', { p_admin_pw: adminPw });
    if (error) throw error;
    return data;
  },
  async hostPoolAdvance(adminPw, fromRound) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_pool_advance', { p_admin_pw: adminPw, p_from_round: fromRound });
    if (error) throw error;
    return data;
  },
  async hostPoolAddLate(adminPw, playerId, division) {
    _assert();
    const { error } = await _sb.rpc('bts_host_pool_add_late', { p_admin_pw: adminPw, p_player_id: playerId, p_div: division });
    if (error) throw error;
  },
  async hostPoolSetSchedule(adminPw, matchId, date, time, court, note) {
    _assert();
    const args = { p_admin_pw: adminPw, p_match_id: matchId, p_date: date || null, p_time: time || null, p_court: court || null };
    if (note !== undefined) args.p_note = note; // undefined = lämna notisen orörd
    const { error } = await _sb.rpc('bts_host_pool_set_schedule', args);
    if (error) throw error;
  },
  async hostAdminResult(adminPw, matchId, o) {
    _assert(); o = o || {};
    const { error } = await _sb.rpc('bts_host_admin_result', {
      p_admin_pw: adminPw, p_match_id: matchId,
      p_games_a: o.gamesA ?? null, p_games_b: o.gamesB ?? null,
      p_score: o.score || null, p_sets: o.sets || null, p_winner_id: o.winnerId || null,
      p_clear: !!o.clear,
    });
    if (error) throw error;
  },
  async hostPoolDefer(matchId, note, playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_host_pool_defer', { p_match_id: matchId, p_note: note || null, p_player_id: playerId, p_pin: pin || '' });
    if (error) throw error;
  },

  async hostLeave(playerId, pin) {
    _assert();
    const { error } = await _sb.rpc('bts_host_leave', { p_player_id: playerId, p_pin: pin || '' });
    if (error) throw error;
  },
  async hostAdminRemove(adminPw, playerId) {
    _assert();
    const { error } = await _sb.rpc('bts_host_admin_remove', { p_admin_pw: adminPw, p_player_id: playerId });
    if (error) throw error;
  },
  async hostApprove(adminPw, requestId) {
    _assert();
    const { data, error } = await _sb.rpc('bts_host_approve_join', { p_admin_pw: adminPw, p_request_id: requestId });
    if (error) throw error;
    return data;
  },

  // Admin lägger till ny spelare (placeras sist i tävlingens stege)
  async adminAddPlayer(adminPw, { name, phone, email, competitionId }) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_add_player', {
      p_admin_pw: adminPw, p_name: name, p_phone: phone || '', p_email: email || '', p_comp: competitionId });
    if (error) throw error;
    return data;
  },

  // ── SPELDAGAR (event) ─────────────────────────────────────────────
  async getEvents(competitionId) {
    _assert();
    const { data, error } = await _sb.from('dropin_events')
      .select('*').eq('competition_id', competitionId).order('play_date');
    if (error) throw error;
    return data || [];
  },
  // Alla anmälningar för tävlingen (gruppera per speldag i klienten)
  async getAllSignups(competitionId) {
    _assert();
    const { data, error } = await _sb.from('dropin_signups')
      .select('player_id, play_date, created_at, player:players(id,name,phone)')
      .eq('competition_id', competitionId);
    if (error) throw error;
    return data || [];
  },
  async adminCreateEvent(adminPw, { competitionId, playDate, name, courts, startTime }) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_create_event', {
      p_admin_pw: adminPw, p_comp: competitionId, p_play_date: playDate,
      p_name: name, p_courts: courts, p_start_time: startTime || '' });
    if (error) throw error;
    return data;
  },
  async adminDeleteEvent(adminPw, eventId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_delete_event', { p_admin_pw: adminPw, p_event_id: eventId });
    if (error) throw error;
  },
  // Ladda upp egen affisch-bild för en speldag (storage)
  async uploadEventPoster(playDate, file) {
    _assert();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `event-${playDate}-${Date.now()}.${ext}`;
    const { error } = await _sb.storage.from('avatars').upload(path, file, { upsert: true, contentType: file.type });
    if (error) throw error;
    return _sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
  },
  // Spara/rensa affisch-url på en speldag (admin). Tom url = ta bort.
  async adminSetEventPoster(adminPw, eventId, url) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_set_event_poster', {
      p_admin_pw: adminPw, p_event_id: eventId, p_url: url || '' });
    if (error) throw error;
  },
  // Redigera en speldag (namn/banor/tid) — funkar även efter publicering
  async adminUpdateEvent(adminPw, eventId, { name, courts, startTime } = {}) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_update_event', {
      p_admin_pw: adminPw, p_event_id: eventId,
      p_name: name || '', p_courts: courts || '', p_start_time: startTime || '' });
    if (error) throw error;
  },
  // Lotta en speldag (banor/tid hämtas från eventet). Returnerar antal matcher.
  async adminDrawWeek(adminPw, competitionId, playDate, courts) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_draw_week', {
      p_admin_pw: adminPw, p_comp: competitionId, p_play_date: playDate, p_courts: courts || null });
    if (error) throw error;
    return data;
  },
  // Publicera ett lottnings-utkast (draft -> scheduled, synligt för spelarna)
  async adminPublishDraw(adminPw, competitionId, playDate) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_publish_draw', {
      p_admin_pw: adminPw, p_comp: competitionId, p_play_date: playDate });
    if (error) throw error;
    return data;
  },
  // Justera en utkast-match manuellt (byt spelare / ändra bana)
  async adminUpdateDropinMatch(adminPw, matchId, playerAId, playerBId, court) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_update_dropin_match', {
      p_admin_pw: adminPw, p_match_id: matchId, p_player_a: playerAId, p_player_b: playerBId, p_court: court || null });
    if (error) throw error;
  },
  // Sätt in en väntande match på en (nu ledig) bana — funkar även efter publicering
  async adminAssignCourt(adminPw, matchId, court, startTime) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_assign_court', {
      p_admin_pw: adminPw, p_match_id: matchId, p_court: court || '', p_start_time: startTime || '' });
    if (error) throw error;
  },
  // Ändra bana och/eller tid på en match (även efter publicering). Tom bana = väntande.
  async adminUpdateMatch(adminPw, matchId, court, startTime) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_update_match', {
      p_admin_pw: adminPw, p_match_id: matchId, p_court: court || '', p_start_time: startTime || '' });
    if (error) throw error;
  },
  // Ta bort en enskild match
  async adminDeleteMatch(adminPw, matchId) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_delete_match', { p_admin_pw: adminPw, p_match_id: matchId });
    if (error) throw error;
  },
  // Sätt spelare + bana + tid på en match (även efter publicering). null spelare = oförändrad.
  async adminSetMatch(adminPw, matchId, playerA, playerB, court, startTime) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_set_match', {
      p_admin_pw: adminPw, p_match_id: matchId,
      p_player_a: playerA || null, p_player_b: playerB || null,
      p_court: court || '', p_start_time: startTime || '' });
    if (error) throw error;
  },
  // ── SHOP (merch, ingen betalning i appen) ────────────────────────
  async shopOrder(playerId, pin, items) {
    _assert();
    const { data, error } = await _sb.rpc('bts_shop_order', {
      p_player_id: playerId, p_pin: pin, p_items: items });
    if (error) throw error;
    return data;
  },
  async shopMyOrders(playerId, pin) {
    _assert();
    const { data, error } = await _sb.rpc('bts_shop_my_orders', { p_player_id: playerId, p_pin: pin });
    if (error) throw error;
    return data || [];
  },
  async shopCancel(playerId, pin, orderId) {
    _assert();
    const { error } = await _sb.rpc('bts_shop_cancel', { p_player_id: playerId, p_pin: pin, p_order_id: orderId });
    if (error) throw error;
  },
  async adminShopOrders(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_shop_orders', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  async adminShopSetStatus(adminPw, orderId, status) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_shop_set_status', { p_admin_pw: adminPw, p_order_id: orderId, p_status: status });
    if (error) throw error;
  },
  async adminShopSetFlag(adminPw, orderId, flag, val) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_shop_set_flag', { p_admin_pw: adminPw, p_order_id: orderId, p_flag: flag, p_val: val });
    if (error) throw error;
  },
  // ── BETALNING (sommarstege) ──────────────────────────────────────
  async getPayments(competitionId) {
    _assert();
    const { data, error } = await _sb.from('dropin_payments').select('*').eq('competition_id', competitionId);
    if (error) throw error;
    return data || [];
  },
  async setPaid(playerId, pin, comp, paid) {
    _assert();
    const { error } = await _sb.rpc('bts_set_paid', { p_player_id: playerId, p_pin: pin, p_comp: comp, p_paid: paid });
    if (error) throw error;
  },
  async adminSetPaid(adminPw, comp, playerId, paid) {
    _assert();
    const { error } = await _sb.rpc('bts_admin_set_paid', { p_admin_pw: adminPw, p_comp: comp, p_player_id: playerId, p_paid: paid });
    if (error) throw error;
  },
  // Para ihop sent tillagda spelare till väntande matcher (utan bana)
  async adminMakeWaitingMatches(adminPw, comp, playDate) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_make_waiting_matches', { p_admin_pw: adminPw, p_comp: comp, p_play_date: playDate });
    if (error) throw error;
    return data;
  },
  async adminSummerBilling(adminPw, comp, fee) {
    _assert();
    const { data, error } = await _sb.rpc('bts_admin_summer_billing', { p_admin_pw: adminPw, p_comp: comp, p_fee: fee });
    if (error) throw error;
    return data || [];
  },

  // ── ADMIN: publicera omgång (flyttar stegen) ──────────────────────────
  // OBS: kräver admin-behörighet. Under nuvarande RLS skrivs inte
  // ladder_positions/competitions med anon-nyckeln — detta aktiveras när
  // vi satt upp inloggning imorgon. Logiken (grannpars-byte) bevaras här.
  async publishRound(competitionId, round) {
    _assert();
    const ladder  = await this.getLadder(competitionId);
    const matches = await this.getMatches(competitionId, round);
    const order = ladder.map(l => l.player_id);             // index 0 = position 1
    matches.forEach(m => {
      if (m.status !== 'confirmed' && m.status !== 'published') return;
      if (m.winner_id === m.player_b_id && m.pos_a && m.pos_b) {
        [order[m.pos_a - 1], order[m.pos_b - 1]] = [order[m.pos_b - 1], order[m.pos_a - 1]];
      }
    });
    // Skriv nya positioner
    const updates = order.map((pid, i) => ({ competition_id: competitionId, player_id: pid, position: i + 1 }));
    const { error: e1 } = await _sb.from('ladder_positions').upsert(updates);
    if (e1) throw e1;
    await _sb.from('matches').update({ status: 'published' })
      .eq('competition_id', competitionId).eq('round', round).eq('status', 'confirmed');
    const { error: e2 } = await _sb.from('competitions')
      .update({ current_round: round + 1 }).eq('id', competitionId);
    if (e2) throw e2;
  },

  // ── NYHETER (artiklar + kommentarer + reaktioner) ─────────────────────
  async newsSave(adminPw, { id, kicker, headline, blocks, ctaLabel, ctaUrl, headerUrl }) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_save', {
      p_admin_pw: adminPw, p_id: id ?? null, p_kicker: kicker || null,
      p_headline: headline || '', p_blocks: blocks || [],
      p_cta_label: ctaLabel || null, p_cta_url: ctaUrl || null,
      p_header_url: headerUrl || null });
    if (error) throw error;
    return data; // id
  },
  async newsListAdmin(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_list_admin', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  async newsGetAdmin(adminPw, id) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_get_admin', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async newsPublish(adminPw, id) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_publish', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
    return data; // num
  },
  async newsUnpublish(adminPw, id) {
    _assert();
    const { error } = await _sb.rpc('bts_news_unpublish', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
  },
  async newsDelete(adminPw, id) {
    _assert();
    const { error } = await _sb.rpc('bts_news_delete', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
  },
  async newsGetPublic(num) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_get_public', { p_num: num });
    if (error) throw error;
    return (data && data[0]) || null;
  },
  async newsListPublic() {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_list_public');
    if (error) throw error;
    return data || [];
  },
  async newsComment(num, name, body) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_comment', { p_num: num, p_name: name, p_body: body });
    if (error) throw error;
    return data;
  },
  async newsComments(num) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_comments', { p_num: num });
    if (error) throw error;
    return data || [];
  },
  async newsReact(num, emoji, client) {
    _assert();
    const { error } = await _sb.rpc('bts_news_react', { p_num: num, p_emoji: emoji, p_client: client });
    if (error) throw error;
  },
  async newsReactions(num, client) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_reactions', { p_num: num, p_client: client });
    if (error) throw error;
    return data || [];
  },
  async newsDeleteComment(adminPw, commentId) {
    _assert();
    const { error } = await _sb.rpc('bts_news_delete_comment', { p_admin_pw: adminPw, p_comment_id: commentId });
    if (error) throw error;
  },
  // ── Generiska landningssidor (slug) ──
  async pageView(slug, client) {
    _assert();
    const { error } = await _sb.rpc('bts_page_view', { p_slug: slug, p_client: client || 'anon' });
    if (error) throw error;
  },
  async pageReact(slug, emoji, client) {
    _assert();
    const { error } = await _sb.rpc('bts_page_react', { p_slug: slug, p_emoji: emoji, p_client: client });
    if (error) throw error;
  },
  async pageReactions(slug, client) {
    _assert();
    const { data, error } = await _sb.rpc('bts_page_reactions', { p_slug: slug, p_client: client });
    if (error) throw error;
    return data || [];
  },
  async pageComment(slug, name, body) {
    _assert();
    const { data, error } = await _sb.rpc('bts_page_comment', { p_slug: slug, p_name: name, p_body: body });
    if (error) throw error;
    return data;
  },
  async pageComments(slug) {
    _assert();
    const { data, error } = await _sb.rpc('bts_page_comments', { p_slug: slug });
    if (error) throw error;
    return data || [];
  },
  async newsView(num, client, source) {
    _assert();
    const { error } = await _sb.rpc('bts_news_view', { p_num: num, p_client: client || 'anon', p_source: source || 'web' });
    if (error) throw error;
  },
  async newsStats(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_stats', { p_admin_pw: adminPw });
    if (error) throw error;
    return data || [];
  },
  async newsOpeners(adminPw, num) {
    _assert();
    const { data, error } = await _sb.rpc('bts_news_openers', { p_admin_pw: adminPw, p_num: num });
    if (error) throw error;
    return data || [];
  },
  // ── SPEED CUP ──
  async scState() {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_state');
    if (error) throw error;
    return data || { players: [], matches: [] };
  },
  async scStart(matchId, scPlayerId) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_start', { p_match_id: matchId, p_sc_player_id: scPlayerId });
    if (error) throw error;
  },
  // ── Servetävling ──
  async scServeLog(name, speed) {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_serve_log', { p_name: name, p_speed: speed });
    if (error) throw error;
    return data;
  },
  async scServeTop(limit = 30) {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_serve_top', { p_limit: limit });
    if (error) throw error;
    return data || [];
  },
  async scServeDel(adminPw, id) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_serve_del', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
  },
  async scReport(matchId, scPlayerId, code, a, b) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_report', { p_match_id: matchId, p_sc_player_id: scPlayerId, p_code: code, p_a: a, p_b: b });
    if (error) throw error;
  },
  async scAddPlayer(adminPw, { name, playerId, pin, grp, seed }) {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_add_player', { p_admin_pw: adminPw, p_name: name, p_player_id: playerId ?? null, p_pin: pin || null, p_grp: grp || null, p_seed: seed ?? null });
    if (error) throw error;
    return data;
  },
  async scSetPlayer(adminPw, id, grp, seed) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_set_player', { p_admin_pw: adminPw, p_id: id, p_grp: grp || null, p_seed: seed ?? null });
    if (error) throw error;
  },
  async scDelPlayer(adminPw, id) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_del_player', { p_admin_pw: adminPw, p_id: id });
    if (error) throw error;
  },
  async scImportKickoff(adminPw) {
    _assert();
    const { data, error } = await _sb.rpc('bts_sc_import_kickoff', { p_admin_pw: adminPw });
    if (error) throw error;
    return Number(data) || 0;
  },
  async scGenGroups(adminPw, groups) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_gen_groups', { p_admin_pw: adminPw, p_groups: Number(groups) || 1 });
    if (error) throw error;
  },
  async scGenKnockout(adminPw, advance, dam) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_gen_knockout', {
      p_admin_pw: adminPw,
      p_advance: (advance == null ? null : Number(advance)),
      p_dam: !!dam,
      p_bronze: false });
    if (error) throw error;
  },
  async scAdminResult(adminPw, matchId, a, b) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_admin_result', { p_admin_pw: adminPw, p_match_id: matchId, p_a: a, p_b: b });
    if (error) throw error;
  },
  async scSetCourt(adminPw, matchId, court) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_set_court', { p_admin_pw: adminPw, p_match_id: matchId, p_court: court || null });
    if (error) throw error;
  },
  async scReset(adminPw, alsoPlayers) {
    _assert();
    const { error } = await _sb.rpc('bts_sc_reset', { p_admin_pw: adminPw, p_players: !!alsoPlayers });
    if (error) throw error;
  },
};

window.BTS = BTS;
