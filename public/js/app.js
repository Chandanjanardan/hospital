(function () {
  const $ = (id) => document.getElementById(id);

  const dateFmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const longFmt = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  const localISO = (d = new Date()) => {
    const off = d.getTimezoneOffset() * 60000;
    return new Date(d.getTime() - off).toISOString().slice(0, 10);
  };
  const shiftISO = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return localISO(d);
  };
  const showDate = (iso) => dateFmt.format(new Date(iso + 'T00:00:00'));

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  let lastSavedId = null;
  // Registration no. of the patient being edited; null while adding a new one
  let editingId = null;
  let editOriginal = null;
  // Where Save and Cancel on the edit form lead back to
  let editReturn = '#register';
  let lastHash = '';

  /* ---------- Session ---------- */

  function backToLogin() {
    window.location.replace('index.html');
  }

  // Any request that finds the session gone sends the user back to sign in
  function handleError(err) {
    if (err.status === 401) return backToLogin();
    toast(err.message);
  }

  $('signOut').addEventListener('click', async (e) => {
    e.preventDefault();
    try { await Api.logout(); } catch { /* signing out locally is enough */ }
    window.location.href = 'index.html';
  });

  /* ---------- Views ---------- */

  function showView() {
    const hash = location.hash;
    // "#edit/12" opens the entry form filled with patient 12; "#patient/12" their history
    const edit = /^#edit\/(\d+)$/.exec(hash);
    const pt = /^#patient\/(\d+)$/.exec(hash);
    const view = pt ? 'patient' : hash === '#register' ? 'register' : 'new';
    // Both are reached from the dashboard, so that stays the highlighted menu item
    const navView = edit || pt ? 'register' : view;
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'view-' + view; });
    document.querySelectorAll('.nav-item').forEach((a) => {
      if (a.dataset.view === navView) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    const title = edit ? 'Edit patient' : pt ? 'Patient history' : view === 'new' ? 'New patient' : 'Dashboard';
    document.title = title + ' · CarePoint Front Desk';
    // An edit opened from a patient's history goes back there afterwards
    if (edit) editReturn = /^#patient\/\d+$/.test(lastHash) ? lastHash : '#register';
    lastHash = hash;
    if (view === 'register') loadRegister();
    else if (pt) loadPatient(Number(pt[1]));
    else if (edit) startEdit(Number(edit[1]));
    else startNewEntry(false);
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', showView);

  // Clicking the link for the page you're already on still resets it
  // (e.g. "New patient" while the saved confirmation is showing)
  document.querySelectorAll('a[href="#new"], a[href="#register"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      const target = link.getAttribute('href');
      const current = location.hash === '#register' ? '#register'
        : !location.hash || location.hash === '#new' ? '#new' : null;
      if (target === current) {
        e.preventDefault();
        if (location.hash !== target) history.replaceState(null, '', target);
        showView();
      }
    });
  });

  /* ---------- New patient form ---------- */

  const form = $('patientForm');
  const fields = ['visitDate', 'gender', 'patientName', 'mobile', 'address'];

  $('todayLabel').textContent = longFmt.format(new Date());

  async function resetForm() {
    form.reset();
    form.visitDate.value = localISO();
    form.visitDate.max = localISO();
    $('remarksCount').textContent = '0 / 500';
    $('mobileMatch').hidden = true;
    fields.forEach((f) => setError(f, ''));
    try {
      const next = await Api.nextRegNo();
      // An edit may have opened while this was loading; its reg. no. stays
      if (editingId === null) $('regNo').textContent = next;
    } catch (err) {
      if (editingId === null) $('regNo').textContent = '—';
      if (err.status === 401) backToLogin();
    }
  }

  const NEW_LEDE = $('newLede').textContent;
  const saveLabel = () => (editingId === null ? 'Save patient' : 'Save changes');

  // Switches the form between adding a patient (id null) and editing one
  function setMode(id) {
    editingId = id;
    editOriginal = null;
    $('newTitle').textContent = id === null ? 'New patient' : 'Edit patient';
    $('newLede').textContent = id === null
      ? NEW_LEDE
      : 'Correct the details and save. The registration number stays the same.';
    $('saveBtn').textContent = saveLabel();
    $('saveBtn').disabled = false;
    // Visit dates are changed on the visits themselves, in the patient's history
    $('visitDate-field').hidden = id !== null;
    $('mobileMatch').hidden = true;
  }

  /* A returning patient should get a new visit, not a second registration.
     Families share numbers, so this only warns; it never blocks the entry. */
  let lookupSeq = 0;
  async function checkMobile() {
    const box = $('mobileMatch');
    const mobile = form.mobile.value;
    const seq = ++lookupSeq;
    if (editingId !== null || !/^[6-9]\d{9}$/.test(mobile)) { box.hidden = true; return; }
    let found;
    try { found = await Api.lookupMobile(mobile); } catch { return; }
    if (seq !== lookupSeq) return; // the number changed while this was loading
    if (!found.length) { box.hidden = true; return; }
    box.innerHTML = '<strong>This number is already registered.</strong> '
      + 'If it’s the same patient, open their history and add a visit instead:<ul>'
      + found.map((p) => `<li><a href="#patient/${p.id}">${escapeHtml(p.patientName)}</a>, ${escapeHtml(p.gender)}, reg. no. ${p.id}</li>`).join('')
      + '</ul>';
    box.hidden = false;
  }

  function readForm() {
    return {
      visitDate: form.visitDate.value,
      gender: (form.querySelector('input[name="gender"]:checked') || {}).value || '',
      patientName: form.patientName.value.trim().replace(/\s+/g, ' '),
      mobile: form.mobile.value.trim(),
      address: form.address.value.trim(),
      remarks: form.remarks.value.trim(),
    };
  }

  async function startEdit(id) {
    $('savedSlip').hidden = true;
    form.hidden = false;
    setMode(id);
    form.reset();
    form.visitDate.max = localISO();
    fields.forEach((f) => setError(f, ''));
    $('remarksCount').textContent = '0 / 500';
    $('regNo').textContent = id;
    // Nothing to save until the patient's details have arrived
    $('saveBtn').disabled = true;

    let p;
    try {
      p = await Api.getPatient(id);
    } catch (err) {
      if (editingId !== id) return;
      handleError(err);
      if (err.status !== 401) location.hash = '#register';
      return;
    }
    if (editingId !== id) return; // moved on while loading

    form.visitDate.value = p.visitDate;
    form.patientName.value = p.patientName;
    form.mobile.value = p.mobile;
    form.address.value = p.address;
    form.remarks.value = p.remarks;
    const radio = form.querySelector(`input[name="gender"][value="${p.gender}"]`);
    if (radio) radio.checked = true;
    $('remarksCount').textContent = p.remarks.length + ' / 500';
    editOriginal = readForm();
    $('saveBtn').disabled = false;
    form.patientName.focus();
  }

  /* After a save the form is swapped for a confirmation slip, so it's obvious
     the entry went through before the next patient starts. */
  function showSavedSlip(p) {
    $('savedRegNo').textContent = p.id;
    $('savedName').textContent = p.patientName;
    $('savedGender').textContent = p.gender;
    $('savedMobile').textContent = '+91 ' + p.mobile.slice(0, 5) + ' ' + p.mobile.slice(5);
    $('savedDate').textContent = showDate(p.visitDate);
    form.hidden = true;
    $('savedSlip').hidden = false;
    // Re-trigger the tick animation each time
    const tick = $('savedSlip').querySelector('.tick');
    tick.replaceWith(tick.cloneNode(true));
    window.scrollTo(0, 0);
    $('savedTitle').focus();
  }

  async function startNewEntry(focus = true) {
    $('savedSlip').hidden = true;
    form.hidden = false;
    setMode(null);
    await resetForm();
    if (focus) form.patientName.focus();
  }

  $('addAnother').addEventListener('click', () => startNewEntry());

  function setError(name, message) {
    const wrap = name === 'gender' ? $('gender-field') : form[name].closest('.field');
    wrap.classList.toggle('has-error', Boolean(message));
    $(name + '-error').textContent = message;
  }

  function validate(data) {
    const errors = {};
    if (editingId === null) {
      if (!data.visitDate) errors.visitDate = 'Choose the visit date.';
      else if (data.visitDate > localISO()) errors.visitDate = 'The visit date can’t be in the future.';
    }
    if (!data.gender) errors.gender = 'Choose a gender.';
    if (data.patientName.length < 2) errors.patientName = 'Enter the patient’s full name.';
    if (!/^[6-9]\d{9}$/.test(data.mobile)) errors.mobile = 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.';
    if (data.address.length < 5) errors.address = 'Enter the address, at least the area and city.';
    return errors;
  }

  form.mobile.addEventListener('input', () => {
    form.mobile.value = form.mobile.value.replace(/\D/g, '').slice(0, 10);
    checkMobile();
  });

  form.remarks.addEventListener('input', () => {
    $('remarksCount').textContent = form.remarks.value.length + ' / 500';
  });

  // Clear a field's error as soon as it is corrected
  form.addEventListener('input', (e) => {
    const name = e.target.name;
    if (fields.includes(name)) setError(name, '');
  });

  function isDirty() {
    if (editingId !== null) {
      if (!editOriginal) return false;
      const now = readForm();
      return Object.keys(now).some((f) => now[f] !== editOriginal[f]);
    }
    return ['patientName', 'mobile', 'address', 'remarks'].some((f) => form[f].value.trim())
      || Boolean(form.querySelector('input[name="gender"]:checked'));
  }

  $('cancelBtn').addEventListener('click', () => {
    if (editingId !== null) {
      if (isDirty() && !confirm('Discard your changes? The patient’s details will stay as they were.')) return;
      location.hash = editReturn;
      return;
    }
    if (isDirty() && !confirm('Discard this entry? The details you typed will be cleared.')) return;
    resetForm();
    form.patientName.focus();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = readForm();

    const errors = validate(data);
    fields.forEach((f) => setError(f, errors[f] || ''));
    const first = fields.find((f) => errors[f]);
    if (first) {
      (first === 'gender' ? $('g-male') : form[first]).focus();
      return;
    }

    const btn = $('saveBtn');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const id = editingId;
    try {
      if (id !== null) {
        const saved = await Api.updatePatient(id, data);
        lastSavedId = saved.id;
        toast(`Changes to ${saved.patientName} (reg. no. ${saved.id}) saved`, 'success');
        // Back to where the edit was opened from; the dashboard highlights the row
        location.hash = editReturn;
        return;
      }
      const saved = await Api.createPatient(data);
      lastSavedId = saved.id;
      showSavedSlip(saved);
      toast(`${saved.patientName} saved as reg. no. ${saved.id}`, 'success');
    } catch (err) {
      if (err.fields) {
        fields.forEach((f) => setError(f, err.fields[f] || ''));
        const bad = fields.find((f) => err.fields[f]);
        if (bad) (bad === 'gender' ? $('g-male') : form[bad]).focus();
      }
      handleError(err);
    } finally {
      btn.disabled = false;
      btn.textContent = saveLabel();
    }
  });

  /* ---------- Toast ---------- */

  let toastTimer;
  function toast(text, type = 'error') {
    const el = $('toast');
    $('toastText').textContent = text;
    el.dataset.type = type;
    el.classList.add('show');
    clearTimeout(toastTimer);
    // Errors stay until closed; confirmations fade on their own
    if (type === 'success') toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
  }
  $('toastClose').addEventListener('click', () => $('toast').classList.remove('show'));

  /* ---------- Dashboard ---------- */

  const fName = $('f-name');
  const fFrom = $('f-from');
  const fTo = $('f-to');

  function setRange(range) {
    const today = localISO();
    const ranges = {
      today: [today, today],
      yesterday: [shiftISO(-1), shiftISO(-1)],
      7: [shiftISO(-6), today],
      30: [shiftISO(-29), today],
      all: ['', ''],
    };
    [fFrom.value, fTo.value] = ranges[range];
    syncChips();
    loadRegister();
  }

  function syncChips() {
    const today = localISO();
    const match = {
      today: fFrom.value === today && fTo.value === today,
      yesterday: fFrom.value === shiftISO(-1) && fTo.value === shiftISO(-1),
      7: fFrom.value === shiftISO(-6) && fTo.value === today,
      30: fFrom.value === shiftISO(-29) && fTo.value === today,
      all: !fFrom.value && !fTo.value,
    };
    document.querySelectorAll('.chip').forEach((c) => {
      c.setAttribute('aria-pressed', String(Boolean(match[c.dataset.range])));
    });
  }

  document.querySelectorAll('.chip').forEach((c) => {
    c.addEventListener('click', () => setRange(c.dataset.range));
  });

  let searchTimer;
  fName.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadRegister, 200);
  });
  [fFrom, fTo].forEach((el) => el.addEventListener('change', () => { syncChips(); loadRegister(); }));
  $('filters').addEventListener('submit', (e) => { e.preventDefault(); loadRegister(); });

  function clearFilters() {
    fName.value = '';
    setRange('all');
    fName.focus();
  }
  $('clearFilters').addEventListener('click', clearFilters);
  $('emptyClear').addEventListener('click', clearFilters);

  function highlight(name, term) {
    const safe = escapeHtml(name);
    if (!term) return safe;
    const re = new RegExp('(' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig');
    return safe.replace(re, '<mark>$1</mark>');
  }

  const genderColor = { Male: 'var(--scrub)', Female: 'var(--band)', Other: 'var(--ink-faint)' };

  function currentFilters() {
    const filters = { name: fName.value, from: fFrom.value, to: fTo.value };
    if (filters.from && filters.to && filters.from > filters.to) {
      [filters.from, filters.to] = [filters.to, filters.from];
    }
    return filters;
  }

  // Downloads the patients the table is showing (same filters) as an Excel file
  $('downloadBtn').addEventListener('click', async () => {
    const btn = $('downloadBtn');
    btn.disabled = true;
    $('downloadLabel').textContent = 'Preparing…';
    try {
      const blob = await Api.exportPatients(currentFilters());
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `patients-${localISO()}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (err) {
      handleError(err);
    } finally {
      btn.disabled = false;
      $('downloadLabel').textContent = 'Download Excel';
    }
  });

  async function loadRegister() {
    const filters = currentFilters();

    let list, todayList;
    try {
      [list, todayList] = await Promise.all([
        Api.listPatients(filters),
        Api.listPatients({ from: localISO(), to: localISO() }),
      ]);
    } catch (err) {
      return handleError(err);
    }

    // Summary
    const count = { Male: 0, Female: 0, Other: 0 };
    list.forEach((p) => { count[p.gender] = (count[p.gender] || 0) + 1; });
    $('t-total').textContent = list.length;
    $('t-male').textContent = count.Male;
    $('t-female').textContent = count.Female;
    $('t-other').textContent = count.Other;
    const bar = $('genderBar').children;
    const total = list.length || 1;
    bar[0].style.width = (count.Male / total) * 100 + '%';
    bar[1].style.width = (count.Female / total) * 100 + '%';
    bar[2].style.width = (count.Other / total) * 100 + '%';

    $('todaySummary').textContent = todayList.length
      ? `${todayList.length} patient${todayList.length === 1 ? '' : 's'} visited today, ${longFmt.format(new Date())}.`
      : `No patient visits yet today, ${longFmt.format(new Date())}.`;

    const term = filters.name.trim();
    $('resultCount').textContent = list.length === 1 ? '1 patient' : `${list.length} patients`;

    // Rows
    $('rows').innerHTML = list.map((p) => `
      <tr data-id="${p.id}" class="${p.id === lastSavedId ? 'row-new' : ''}">
        <td class="col-reg">#${p.id}</td>
        <td class="col-date">${p.lastVisit ? showDate(p.lastVisit) : '—'}</td>
        <td class="col-name"><a class="name-link" href="#patient/${p.id}"><strong>${highlight(p.patientName, term)}</strong></a></td>
        <td class="col-gender"><span class="g-tag"><span class="swatch" style="background:${genderColor[p.gender]}"></span>${escapeHtml(p.gender)}</span></td>
        <td class="col-mobile">+91 ${escapeHtml(p.mobile.slice(0, 5))} ${escapeHtml(p.mobile.slice(5))}</td>
        <td class="col-address">${escapeHtml(p.address)}</td>
        <td class="col-remarks">${p.remarks ? escapeHtml(p.remarks) : '<span style="color:var(--ink-faint)">None</span>'}</td>
        <td class="col-visits">${p.visitCount} visit${p.visitCount === 1 ? '' : 's'}</td>
        <td class="col-edit"><a class="row-edit" href="#edit/${p.id}" aria-label="Edit ${escapeHtml(p.patientName)}, registration no. ${p.id}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>Edit</a></td>
      </tr>`).join('');

    $('empty').hidden = list.length > 0;
    $('downloadBtn').hidden = list.length === 0;
    document.querySelector('.register').hidden = list.length === 0;
    lastSavedId = null;
  }

  // Clicking anywhere on a row opens that patient's history; the name is the
  // keyboard route, and the Edit button keeps its own destination
  $('rows').addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    if (String(window.getSelection())) return; // selecting text to copy, not opening
    const row = e.target.closest('tr[data-id]');
    if (row) location.hash = '#patient/' + row.dataset.id;
  });

  /* ---------- Patient history ---------- */

  const NOTES_MAX = 2000;
  let patient = null;        // the patient whose history is open, with .visits
  let visitEditing = null;   // 'new', a visit id, or null when no form is open
  let lastVisitId = null;    // highlighted once after it is saved

  const showStamp = (iso) => dateFmt.format(new Date(iso));

  async function loadPatient(id) {
    visitEditing = null;
    if (!patient || patient.id !== id) {
      patient = null;
      $('ptName').innerHTML = '&nbsp;';
      $('ptMeta').innerHTML = '&nbsp;';
      ['ptMobile', 'ptAddress', 'ptRemarks', 'visitCount'].forEach((el) => { $(el).textContent = ''; });
      $('visitList').innerHTML = '';
    }
    let p;
    try {
      p = await Api.getPatient(id);
    } catch (err) {
      if (location.hash !== '#patient/' + id) return;
      handleError(err);
      if (err.status !== 401) location.hash = '#register';
      return;
    }
    if (location.hash !== '#patient/' + id) return; // moved on while loading
    patient = p;
    renderPatient();
  }

  function renderPatient() {
    $('ptName').textContent = patient.patientName;
    $('ptMeta').textContent = `Registration no. ${patient.id} · ${patient.gender}`;
    $('ptMobile').textContent = '+91 ' + patient.mobile.slice(0, 5) + ' ' + patient.mobile.slice(5);
    $('ptAddress').textContent = patient.address;
    $('ptRemarks').textContent = patient.remarks || 'None';
    $('ptEdit').href = '#edit/' + patient.id;
    renderVisits();
  }

  function visitCard(v) {
    const edited = v.updatedAt ? ` · Edited by ${escapeHtml(v.updatedBy)} on ${showStamp(v.updatedAt)}` : '';
    return `
      <article class="visit${v.id === lastVisitId ? ' visit-new' : ''}">
        <div class="visit-head">
          <h3>${longFmt.format(new Date(v.visitDate + 'T00:00:00'))}</h3>
          <button type="button" class="row-edit" data-edit-visit="${v.id}">${v.notes ? 'Edit' : 'Add notes'}</button>
        </div>
        ${v.notes
          ? `<p class="visit-notes">${escapeHtml(v.notes)}</p>`
          : '<p class="visit-notes is-empty">Nothing written for this visit yet.</p>'}
        <p class="visit-meta">Recorded by ${escapeHtml(v.createdBy)} on ${showStamp(v.createdAt)}${edited}</p>
      </article>`;
  }

  function visitForm(v) {
    return `
      <form class="visit visit-form" id="visitForm" novalidate>
        <h3>${v ? 'Edit visit' : 'Add visit'}</h3>
        <div class="field field-date">
          <label for="vDate">Visit date</label>
          <input class="input" type="date" id="vDate" name="visitDate" max="${localISO()}" value="${v ? v.visitDate : localISO()}" required>
          <span class="field-error" id="vDate-error"></span>
        </div>
        <div class="field">
          <label for="vNotes">What was done <span class="optional">(can be added later)</span></label>
          <textarea class="input" id="vNotes" name="notes" maxlength="${NOTES_MAX}" placeholder="Complaint, examination, treatment given, medicines, advice">${v ? escapeHtml(v.notes) : ''}</textarea>
          <span class="field-error" id="vNotes-error"></span>
        </div>
        <div class="visit-actions">
          <button type="button" class="btn btn-quiet" data-cancel-visit>Cancel</button>
          <button type="submit" class="btn btn-primary" id="visitSave">Save visit</button>
        </div>
      </form>`;
  }

  function renderVisits() {
    const visits = patient.visits;
    $('visitCount').textContent = visits.length === 1 ? '1 visit' : `${visits.length} visits`;
    const cards = visits.map((v) => (v.id === visitEditing ? visitForm(v) : visitCard(v))).join('');
    $('visitList').innerHTML = (visitEditing === 'new' ? visitForm(null) : '')
      + (cards || (visitEditing === 'new' ? '' : '<p class="visit-none">No visits recorded yet. Use “Add visit” to record the first one.</p>'));
    lastVisitId = null;
  }

  // True when the open visit form holds something that hasn't been saved
  function visitDirty() {
    const f = $('visitForm');
    if (!f) return false;
    const v = patient.visits.find((x) => x.id === visitEditing);
    return v
      ? f.visitDate.value !== v.visitDate || f.notes.value.trim() !== v.notes
      : Boolean(f.notes.value.trim());
  }

  function openVisitForm(which) {
    if (visitEditing === which) { $('vNotes').focus(); return; }
    if (visitDirty() && !confirm('Discard what you typed for the other visit?')) return;
    visitEditing = which;
    renderVisits();
    $('visitForm').scrollIntoView({ block: 'nearest' });
    $('vNotes').focus();
  }

  $('addVisitBtn').addEventListener('click', () => { if (patient) openVisitForm('new'); });

  $('visitList').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-visit]');
    if (edit) return openVisitForm(Number(edit.dataset.editVisit));
    if (e.target.closest('[data-cancel-visit]')) {
      if (visitDirty() && !confirm('Discard what you typed? The visit will stay as it was.')) return;
      visitEditing = null;
      renderVisits();
    }
  });

  function setVisitError(id, message) {
    $(id).closest('.field').classList.toggle('has-error', Boolean(message));
    $(id + '-error').textContent = message || '';
  }

  $('visitList').addEventListener('input', (e) => {
    if (e.target.id === 'vDate' || e.target.id === 'vNotes') setVisitError(e.target.id, '');
  });

  $('visitList').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { visitDate: f.visitDate.value, notes: f.notes.value.trim() };

    let dateError = '';
    if (!data.visitDate) dateError = 'Choose the visit date.';
    else if (data.visitDate > localISO()) dateError = 'The visit date can’t be in the future.';
    setVisitError('vDate', dateError);
    if (dateError) { f.visitDate.focus(); return; }

    const btn = $('visitSave');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const which = visitEditing;
    const forPatient = patient;
    try {
      const saved = which === 'new'
        ? await Api.addVisit(forPatient.id, data)
        : await Api.updateVisit(which, data);
      forPatient.visits = forPatient.visits.filter((v) => v.id !== saved.id).concat(saved)
        .sort((a, b) => (a.visitDate === b.visitDate ? b.id - a.id : a.visitDate < b.visitDate ? 1 : -1));
      if (patient !== forPatient) return; // another patient was opened meanwhile
      visitEditing = null;
      lastVisitId = saved.id;
      renderVisits();
      toast(which === 'new' ? `Visit on ${showDate(saved.visitDate)} added` : `Visit on ${showDate(saved.visitDate)} updated`, 'success');
    } catch (err) {
      if (err.fields && $('visitForm')) {
        setVisitError('vDate', err.fields.visitDate);
        setVisitError('vNotes', err.fields.notes);
      }
      handleError(err);
      if ($('visitSave')) {
        $('visitSave').disabled = false;
        $('visitSave').textContent = 'Save visit';
      }
    }
  });

  // Only show the app once the session is confirmed
  Api.me()
    .then((user) => {
      $('userName').textContent = user.name;
      $('userId').textContent = user.userId;
      document.body.classList.remove('is-loading');
      showView();
    })
    .catch(backToLogin);
})();
