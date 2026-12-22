// Fake do Firebase compat (app/auth/firestore/app-check) para E2E local.
// Servido via page.route no lugar dos scripts gstatic: NENHUMA chamada sai
// para o Firebase real/produção. Estado em localStorage (sobrevive a reload
// e troca de conta no mesmo contexto), semeado por window.__E2E_SEED__.
(function () {
  'use strict';
  var DB_KEY = 'e2eFakeDb';
  var UID_KEY = 'e2eFakeUid';

  function lerDb() {
    try {
      var bruto = localStorage.getItem(DB_KEY);
      if (bruto) return JSON.parse(bruto);
    } catch (e) { /* semeia abaixo */ }
    var seed = window.__E2E_SEED__ || { authUsers: [], collections: {} };
    var db = { authUsers: seed.authUsers || [], collections: seed.collections || {} };
    salvarDb(db);
    return db;
  }
  function salvarDb(db) {
    try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) { /* quota: ignora */ }
  }
  function colecao(db, nome) {
    if (!db.collections[nome]) db.collections[nome] = {};
    return db.collections[nome];
  }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function novoId() { return 'e2e-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

  // ---------- Auth ----------
  var ouvintes = [];
  function usuarioPublico(registro) {
    if (!registro) return null;
    return {
      uid: registro.uid,
      email: registro.email,
      displayName: registro.displayName || '',
      emailVerified: true,
      photoURL: null,
      metadata: { creationTime: '2026-12-01T12:00:00.000Z', lastSignInTime: new Date().toISOString() },
      providerData: [{ providerId: 'password', email: registro.email }],
      multiFactor: { enrolledFactors: registro.mfa ? [{ uid: 'fator-teste', factorId: 'totp', displayName: 'TESTE' }] : [] },
      getIdToken: function () { return Promise.resolve('e2e-token-' + registro.uid); },
      getIdTokenResult: function () {
        return Promise.resolve({ token: 'e2e-token-' + registro.uid, signInProvider: 'password', claims: { firebase: { sign_in_provider: 'password' } } });
      },
      reload: function () { return Promise.resolve(); },
      reauthenticateWithCredential: function () { return Promise.resolve({ user: this }); },
      reauthenticateWithPopup: function () { return Promise.resolve({ user: this }); },
      linkWithCredential: function () { return Promise.resolve({ user: this }); },
      updateEmail: function () { return Promise.resolve(); },
      updatePassword: function () { return Promise.resolve(); },
      sendEmailVerification: function () { return Promise.resolve(); },
      delete: function () { return Promise.resolve(); },
    };
  }
  function registroAtual() {
    var uid = null;
    try { uid = localStorage.getItem(UID_KEY); } catch (e) { /* noop */ }
    if (!uid) return null;
    return lerDb().authUsers.find(function (u) { return u.uid === uid; }) || null;
  }
  function emitirAuth() {
    var user = usuarioPublico(registroAtual());
    auth.currentUser = user;
    ouvintes.slice().forEach(function (cb) { try { cb(user); } catch (e) { console.warn(e); } });
  }
  function erroAuth(code) { var e = new Error('Firebase: Error (' + code + ').'); e.code = code; return e; }

  var auth = {
    currentUser: null,
    onAuthStateChanged: function (cb) {
      ouvintes.push(cb);
      setTimeout(function () { try { cb(usuarioPublico(registroAtual())); } catch (e) { console.warn(e); } }, 0);
      return function () { ouvintes = ouvintes.filter(function (o) { return o !== cb; }); };
    },
    signInWithEmailAndPassword: function (email, senha) {
      var db = lerDb();
      var registro = db.authUsers.find(function (u) { return u.email === String(email || '').trim().toLowerCase(); });
      if (!registro || registro.password !== senha) return Promise.reject(erroAuth('auth/invalid-credential'));
      if (registro.mfa && !window.__E2E_MFA_OK__) {
        var e = erroAuth('auth/multi-factor-auth-required');
        e.customData = { _tokenResponse: {} };
        return Promise.reject(e);
      }
      try { localStorage.setItem(UID_KEY, registro.uid); } catch (err) { /* noop */ }
      setTimeout(emitirAuth, 0);
      return Promise.resolve({ user: usuarioPublico(registro) });
    },
    createUserWithEmailAndPassword: function () { return Promise.reject(erroAuth('auth/admin-restricted-operation')); },
    signInWithPopup: function () { return Promise.reject(erroAuth('auth/popup-closed-by-user')); },
    signInWithRedirect: function () { return Promise.resolve(); },
    getRedirectResult: function () { return Promise.resolve(null); },
    signInWithCredential: function () { return Promise.reject(erroAuth('auth/invalid-credential')); },
    signOut: function () {
      try { localStorage.removeItem(UID_KEY); } catch (e) { /* noop */ }
      window.__E2E_MFA_OK__ = false;
      setTimeout(emitirAuth, 0);
      return Promise.resolve();
    },
    sendPasswordResetEmail: function () { return Promise.resolve(); },
    setPersistence: function () { return Promise.resolve(); },
    useDeviceLanguage: function () { /* noop */ },
  };

  // ---------- Firestore ----------
  function snapshotDoc(id, data) {
    return {
      id: id,
      exists: data !== undefined && data !== null,
      data: function () { return clone(data); },
      ref: null,
    };
  }
  function aplicarFiltros(docs, filtros) {
    return docs.filter(function (d) {
      return filtros.every(function (f) {
        var valor = f.campo === '__name__' ? d.id : d.data[f.campo];
        switch (f.op) {
          case '==': return valor === f.valor;
          case '!=': return valor !== f.valor;
          case '>': return valor > f.valor;
          case '>=': return valor >= f.valor;
          case '<': return valor < f.valor;
          case '<=': return valor <= f.valor;
          case 'in': return Array.isArray(f.valor) && f.valor.indexOf(valor) >= 0;
          case 'array-contains': return Array.isArray(valor) && valor.indexOf(f.valor) >= 0;
          default: return true;
        }
      });
    });
  }
  function query(nome, filtros, ordenacoes, limite, cursor) {
    var q = {
      where: function (campo, op, valor) {
        var campoNome = campo && campo.__fieldPath ? '__name__' : campo;
        return query(nome, filtros.concat([{ campo: campoNome, op: op, valor: valor }]), ordenacoes, limite, cursor);
      },
      orderBy: function (campo, dir) {
        var campoNome = campo && campo.__fieldPath ? '__name__' : campo;
        return query(nome, filtros, ordenacoes.concat([{ campo: campoNome, dir: dir || 'asc' }]), limite, cursor);
      },
      limit: function (n) { return query(nome, filtros, ordenacoes, n, cursor); },
      startAfter: function (docSnap) { return query(nome, filtros, ordenacoes, limite, docSnap); },
      get: function () {
        var db = lerDb();
        var col = colecao(db, nome);
        var docs = Object.keys(col).map(function (id) { return { id: id, data: col[id] }; });
        docs = aplicarFiltros(docs, filtros);
        ordenacoes.slice().reverse().forEach(function (o) {
          docs.sort(function (a, b) {
            var va = o.campo === '__name__' ? a.id : a.data[o.campo];
            var vb = o.campo === '__name__' ? b.id : b.data[o.campo];
            var cmp = String(va == null ? '' : va).localeCompare(String(vb == null ? '' : vb));
            return o.dir === 'desc' ? -cmp : cmp;
          });
        });
        if (cursor && cursor.id) {
          var idx = docs.findIndex(function (d) { return d.id === cursor.id; });
          if (idx >= 0) docs = docs.slice(idx + 1);
        }
        if (limite) docs = docs.slice(0, limite);
        var snaps = docs.map(function (d) { var s = snapshotDoc(d.id, d.data); s.ref = docRef(nome, d.id); return s; });
        return Promise.resolve({
          docs: snaps, size: snaps.length, empty: snaps.length === 0,
          forEach: function (cb) { snaps.forEach(cb); },
        });
      },
      onSnapshot: function (cb, errCb) {
        var cancelado = false;
        var entregar = function () {
          if (cancelado) return;
          q.get().then(function (snap) { if (!cancelado) cb(snap); }).catch(function (e) { if (errCb) errCb(e); });
        };
        entregar();
        var timer = setInterval(entregar, 2000);
        return function () { cancelado = true; clearInterval(timer); };
      },
    };
    return q;
  }
  function docRef(nome, id) {
    id = id || novoId();
    return {
      id: id,
      collection: function (sub) { return colecaoRef(nome + '/' + id + '/' + sub); },
      get: function () {
        var db = lerDb();
        var data = colecao(db, nome)[id];
        var snap = snapshotDoc(id, data === undefined ? null : data);
        snap.ref = docRef(nome, id);
        return Promise.resolve(snap);
      },
      set: function (data, opts) {
        var db = lerDb(); var col = colecao(db, nome);
        col[id] = opts && opts.merge ? Object.assign({}, col[id] || {}, clone(data)) : clone(data);
        salvarDb(db);
        return Promise.resolve();
      },
      update: function (data) {
        var db = lerDb(); var col = colecao(db, nome);
        if (!col[id]) { var e = new Error('No document to update'); e.code = 'not-found'; return Promise.reject(e); }
        col[id] = Object.assign({}, col[id], clone(data));
        salvarDb(db);
        return Promise.resolve();
      },
      delete: function () {
        var db = lerDb(); delete colecao(db, nome)[id]; salvarDb(db);
        return Promise.resolve();
      },
      onSnapshot: function (cb) {
        var cancelado = false;
        var entregar = function () { if (!cancelado) docRef(nome, id).get().then(cb); };
        entregar();
        var timer = setInterval(entregar, 2000);
        return function () { cancelado = true; clearInterval(timer); };
      },
    };
  }
  function colecaoRef(nome) {
    var base = query(nome, [], [], null, null);
    base.doc = function (id) { return docRef(nome, id); };
    base.add = function (data) {
      var ref = docRef(nome, novoId());
      return ref.set(data).then(function () { return ref; });
    };
    return base;
  }

  var firestore = {
    collection: colecaoRef,
    doc: function (caminho) {
      var partes = String(caminho).split('/');
      return docRef(partes.slice(0, -1).join('/'), partes[partes.length - 1]);
    },
    batch: function () {
      var ops = [];
      var batch = {
        set: function (ref, data, opts) { ops.push(function () { return ref.set(data, opts); }); return batch; },
        update: function (ref, data) { ops.push(function () { return ref.update(data); }); return batch; },
        delete: function (ref) { ops.push(function () { return ref.delete(); }); return batch; },
        commit: function () {
          return ops.reduce(function (p, op) { return p.then(op); }, Promise.resolve());
        },
      };
      return batch;
    },
    runTransaction: function (fn) {
      var tx = {
        get: function (ref) { return ref.get(); },
        set: function (ref, data, opts) { ref.set(data, opts); return tx; },
        update: function (ref, data) { ref.update(data); return tx; },
        delete: function (ref) { ref.delete(); return tx; },
      };
      return Promise.resolve(fn(tx));
    },
    enablePersistence: function () { return Promise.resolve(); },
    disableNetwork: function () { return Promise.resolve(); },
    enableNetwork: function () { return Promise.resolve(); },
    terminate: function () { return Promise.resolve(); },
    clearPersistence: function () { return Promise.resolve(); },
    settings: function () { /* noop */ },
  };

  function Timestamp(segundos, nanos) { this.seconds = segundos; this.nanoseconds = nanos || 0; }
  Timestamp.now = function () { return Timestamp.fromDate(new Date()); };
  Timestamp.fromDate = function (d) { return new Timestamp(Math.floor(d.getTime() / 1000), 0); };
  Timestamp.fromMillis = function (ms) { return Timestamp.fromDate(new Date(ms)); };
  Timestamp.prototype.toDate = function () { return new Date(this.seconds * 1000); };
  Timestamp.prototype.toMillis = function () { return this.seconds * 1000; };
  Timestamp.prototype.toJSON = function () { return this.toDate().toISOString(); };

  // ---------- global firebase ----------
  window.firebase = {
    initializeApp: function () { return { name: '[DEFAULT]' }; },
    app: function () { return { name: '[DEFAULT]' }; },
    apps: [],
    auth: Object.assign(function () { return auth; }, {
      GoogleAuthProvider: function () {
        this.setCustomParameters = function () { /* noop */ };
        this.addScope = function () { /* noop */ };
      },
      EmailAuthProvider: { credential: function (email, senha) { return { providerId: 'password', email: email, password: senha }; } },
      RecaptchaVerifier: function () {
        this.render = function () { return Promise.resolve(1); };
        this.verify = function () { return Promise.resolve('e2e-recaptcha'); };
        this.clear = function () { /* noop */ };
      },
      Auth: { Persistence: { LOCAL: 'local', SESSION: 'session', NONE: 'none' } },
    }),
    firestore: Object.assign(function () { return firestore; }, {
      Timestamp: Timestamp,
      FieldPath: { documentId: function () { return { __fieldPath: true }; } },
      FieldValue: {
        serverTimestamp: function () { return new Date().toISOString(); },
        arrayUnion: function () { return Array.prototype.slice.call(arguments); },
        arrayRemove: function () { return []; },
        increment: function (n) { return n; },
        delete: function () { return null; },
      },
    }),
    appCheck: Object.assign(function () {
      return {
        activate: function () { /* noop */ },
        getToken: function () { return Promise.resolve({ token: 'e2e-appcheck' }); },
        setTokenAutoRefreshEnabled: function () { /* noop */ },
      };
    }, {
      ReCaptchaEnterpriseProvider: function () { /* noop */ },
      ReCaptchaV3Provider: function () { /* noop */ },
    }),
    storage: function () {
      return {
        ref: function () {
          return {
            put: function () { return Promise.resolve({ ref: { getDownloadURL: function () { return Promise.resolve(''); } } }); },
            getDownloadURL: function () { return Promise.resolve(''); },
            delete: function () { return Promise.resolve(); },
          };
        },
      };
    },
  };
  window.firebase.auth.GoogleAuthProvider.credential = function () { return { providerId: 'google.com' }; };
  window.__E2E_FIREBASE_FAKE__ = true;
})();
