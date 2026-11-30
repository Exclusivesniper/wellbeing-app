/* AuraTuned backend bridge: Supabase accounts, cloud sync, community and challenges.
   The app code talks to a small "claude.use(...)" style interface; this file backs it with Supabase. */
(function () {
  const SB_URL = 'https://ifouqcxjqzlgqccoxzog.supabase.co';
  const SB_KEY = 'sb_publishable_Sx5bmRoc1r-AwHYP3J8W5w_i5LA3E5g'; // publishable key: safe to ship in the app
  // AI Coach Pro ($10/month). Fill these in once the app's Stripe account is set up.
  const PRO_PAYMENT_LINK = 'https://buy.stripe.com/4gM6oJgh3eW8egi9385EY00';   // Stripe Payment Link URL for the $10/month subscription
  const PRO_PORTAL_LINK = 'https://billing.stripe.com/p/login/4gM6oJgh3eW8egi9385EY00';    // Stripe customer portal login link (manage / cancel)
  const PFX = 'wb2_', SKIP = new Set(['wb2_tab']);
  const lsGet = k => { try { return localStorage.getItem(k) } catch (e) { return null } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v) } catch (e) {} };

  let sb = null, uid = null, email = null, admin = false;
  try { if (window.supabase) sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) } catch (e) { sb = null }
  window.__sb = sb;

  /* ---------- cloud sync of personal data ---------- */
  function localData() {
    const d = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(PFX) && !SKIP.has(k) && !k.startsWith('wb2__')) d[k] = localStorage.getItem(k) } } catch (e) {}
    return d;
  }
  let pushT = null;
  async function push() {
    if (!sb || !uid) return;
    let now = lsGet('wb2__changed'); if (!now) { now = new Date().toISOString(); lsSet('wb2__changed', now) }
    const { error } = await sb.from('user_state').upsert({ user_id: uid, data: localData(), updated_at: now });
    if (!error) lsSet('wb2__synced', now);
  }
  window.__wbDirty = function () { lsSet('wb2__changed', new Date().toISOString()); clearTimeout(pushT); pushT = setTimeout(push, 2500) };
  async function pull() {
    const { data: row } = await sb.from('user_state').select('data,updated_at').eq('user_id', uid).maybeSingle();
    const changed = lsGet('wb2__changed') || '1970-01-01T00:00:00Z';
    if (row && row.data && Object.keys(row.data).length && new Date(row.updated_at) > new Date(changed)) {
      Object.entries(row.data).forEach(([k, v]) => { if (typeof v === 'string' && k.startsWith(PFX)) lsSet(k, v) });
      lsSet('wb2__changed', row.updated_at); lsSet('wb2__synced', row.updated_at);
      let again = false; try { again = sessionStorage.getItem('wb_pulled') === row.updated_at } catch (e) {}
      if (!again) { try { sessionStorage.setItem('wb_pulled', row.updated_at) } catch (e) {} location.reload(); return }
    } else { await push() }
  }

  const ready = (async () => {
    if (!sb) return;
    try {
      const { data } = await sb.auth.getSession();
      const s = data && data.session;
      uid = s ? s.user.id : null; email = s ? s.user.email : null;
      if (uid) {
        const { data: p } = await sb.from('profiles').select('is_admin,name').eq('id', uid).maybeSingle();
        admin = !!(p && p.is_admin);
        await pull();
      }
    } catch (e) { uid = null }
  })();

  window.__wbSetName = async function (name) { await ready; if (sb && uid) await sb.from('profiles').update({ name: String(name || '').slice(0, 40) }).eq('id', uid) };

  /* ---------- account UI hooks ---------- */
  window.__wbAuth = {
    ready, available: () => !!sb,
    who: () => ({ uid, email }),
    async signUp(em, pw, name) {
      const { data, error } = await sb.auth.signUp({ email: em, password: pw, options: { data: { name: name || '' }, emailRedirectTo: (location.protocol.startsWith('http') ? location.origin + location.pathname : 'https://auratuned.com/') } });
      if (error) throw error; return !!(data && data.session);
    },
    async signIn(em, pw) { const { error } = await sb.auth.signInWithPassword({ email: em, password: pw }); if (error) throw error },
    async signOut() { await push(); await sb.auth.signOut() },
    async reset(em) { const { error } = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname }); if (error) throw error }
  };

  /* ---------- community + challenges data layer ---------- */
  const watchers = { posts: new Set(), ch: {} };
  async function loadPosts() {
    const { data: p, error } = await sb.from('posts').select('id,user_id,grp,body,created_at').order('created_at', { ascending: false }).limit(150);
    if (error) throw error;
    const ids = p.map(x => x.id);
    const likes = ids.length ? ((await sb.from('post_likes').select('post_id,user_id').in('post_id', ids)).data || []) : [];
    const reps = ids.length ? ((await sb.from('post_reports').select('post_id,user_id').in('post_id', ids)).data || []) : [];
    const docs = p.map(x => {
      const body = { uid: x.user_id, text: x.body, group: x.grp, t: Date.parse(x.created_at), likes: likes.filter(l => l.post_id === x.id).map(l => l.user_id), reports: reps.filter(r => r.post_id === x.id).map(r => r.user_id) };
      return { id: x.id, exists: true, data: () => body };
    });
    return { docs, size: docs.length, empty: !docs.length };
  }
  async function loadCh(cid) {
    const { data, error } = await sb.from('challenge_members').select('user_id,days,joined_at').eq('challenge_id', cid);
    if (error) throw error;
    const docs = data.map(x => { const b = { uid: x.user_id, days: x.days || [], joined: Date.parse(x.joined_at) }; return { id: x.user_id, exists: true, data: () => b } });
    return { docs, size: docs.length, empty: !docs.length };
  }
  async function refreshPosts() { try { const s = await loadPosts(); watchers.posts.forEach(f => f(s)) } catch (e) {} }
  async function refreshCh(cid) { try { const s = await loadCh(cid); (watchers.ch[cid] || new Set()).forEach(f => f(s)) } catch (e) {} }
  let rt = null;
  function realtime() {
    if (rt || !sb) return;
    rt = sb.channel('wb-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'posts' }, refreshPosts)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'post_likes' }, refreshPosts)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'challenge_members' }, p => { const c = (p.new && p.new.challenge_id) || (p.old && p.old.challenge_id); if (c) refreshCh(c); else Object.keys(watchers.ch).forEach(refreshCh) })
      .subscribe();
    setInterval(() => { if (document.visibilityState === 'visible') { refreshPosts(); Object.keys(watchers.ch).forEach(refreshCh) } }, 30000);
  }
  function collection(path) {
    const parts = path.split('/');
    const q = {
      orderBy() { return q }, limit() { return q }, where() { return q },
      onSnapshot(next, err) {
        realtime();
        if (path === 'posts') { watchers.posts.add(next); loadPosts().then(next).catch(e => err && err({ code: 'unavailable', message: String(e.message || e) })); return () => watchers.posts.delete(next) }
        if (parts[0] === 'challenges' && parts[2] === 'members') { const c = parts[1]; (watchers.ch[c] = watchers.ch[c] || new Set()).add(next); loadCh(c).then(next).catch(e => err && err({ code: 'unavailable', message: String(e.message || e) })); return () => watchers.ch[c].delete(next) }
        return () => {};
      },
      async add(d) {
        if (path !== 'posts') throw { code: 'invalid_argument' };
        const { error } = await sb.from('posts').insert({ grp: d.group, body: String(d.text || '').slice(0, 500) });
        if (error) throw { code: 'invalid_argument', message: error.message };
        refreshPosts(); return {};
      }
    };
    return q;
  }
  function doc(path) {
    const p = path.split('/');
    if (p[0] === 'posts') {
      const id = p[1];
      return {
        async update(d) {
          if ('likes' in d) {
            if ((d.likes || []).includes(uid)) await sb.from('post_likes').upsert({ post_id: id, user_id: uid });
            else await sb.from('post_likes').delete().eq('post_id', id).eq('user_id', uid);
          }
          if ('reports' in d && (d.reports || []).includes(uid)) await sb.from('post_reports').upsert({ post_id: id, user_id: uid });
          refreshPosts();
        },
        async delete() { const { error } = await sb.from('posts').delete().eq('id', id); if (error) throw { code: 'invalid_argument' }; refreshPosts() }
      };
    }
    if (p[0] === 'challenges') {
      const cid = p[1];
      return {
        async set(d) { const { error } = await sb.from('challenge_members').upsert({ challenge_id: cid, user_id: uid, days: d.days || [] }); if (error) throw { code: 'invalid_argument' }; refreshCh(cid) },
        async update(d) { const { error } = await sb.from('challenge_members').update({ days: d.days || [] }).eq('challenge_id', cid).eq('user_id', uid); if (error) throw { code: 'invalid_argument' }; refreshCh(cid) },
        async delete() { await sb.from('challenge_members').delete().eq('challenge_id', cid).eq('user_id', uid); refreshCh(cid) }
      };
    }
    throw new TypeError('unsupported path');
  }
  const dbApi = { collection, doc };
  const userApi = {
    async id() { return uid }, async me() { return { id: uid } },
    async isOwner() { return admin }, async canEdit() { return admin }, async can() { return true },
    async profiles(ids) {
      const out = {}; if (!ids || !ids.length) return out;
      const { data } = await sb.from('profiles').select('id,name').in('id', ids);
      (data || []).forEach(r => out[r.id] = { name: r.name || '' }); return out;
    }
  };
  async function coach(input) {
    const msgs = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const { data } = await sb.auth.getSession();
    const tok = data && data.session && data.session.access_token;
    if (!tok) throw { code: 'not_granted' };
    let r;
    try { r = await fetch(SB_URL + '/functions/v1/coach', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok, apikey: SB_KEY }, body: JSON.stringify({ messages: msgs }) }) }
    catch (e) { throw { code: 'unavailable' } }
    let j = {}; try { j = await r.json() } catch (e) {}
    if (!r.ok) throw { code: j.error === 'upgrade' ? 'upgrade' : j.error === 'limit' ? 'limit' : j.error === 'setup' || j.error === 'auth' ? 'setup' : 'unavailable' };
    return { text: j.text || '', truncated: false };
  }
  window.__wbPro = async function () {
    await ready;
    if (!sb || !uid) return { signedIn: false };
    const [{ data: sub }, { data: prof }] = await Promise.all([
      sb.from('subscriptions').select('status,current_period_end').eq('user_id', uid).maybeSingle(),
      sb.from('profiles').select('is_admin').eq('id', uid).maybeSingle()
    ]);
    const active = !!sub && ['active', 'trialing'].includes(sub.status);
    let pay = '';
    if (PRO_PAYMENT_LINK) { const u = new URL(PRO_PAYMENT_LINK); u.searchParams.set('client_reference_id', uid); if (email) u.searchParams.set('prefilled_email', email); pay = u.toString() }
    return { signedIn: true, active, admin: !!(prof && prof.is_admin), pay, portal: PRO_PORTAL_LINK };
  };
  window.claude = {
    async use(name) {
      await ready;
      if (!sb || !uid) return null;
      if (name === 'db') return dbApi;
      if (name === 'user') return userApi;
      if (name === 'sample') return coach;
      return null;
    }
  };
})();
