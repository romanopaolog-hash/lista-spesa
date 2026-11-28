const memberProfileListeners = [];
let profileRevision = 0;
let savedProfile = {};
let draftPhoto = '';
let photoCrop = null;
let photoDrag = null;

function clearMemberProfiles() {
    memberProfileListeners.splice(0).forEach(stop => stop());
}

function showAvatar(container, photo, name) {
    container.replaceChildren();
    if (photo?.startsWith('data:image/jpeg;base64,')) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = photo;
        container.append(image);
    } else {
        container.textContent = Array.from(name.trim() || '•')[0].toLocaleUpperCase('it');
    }
}

function bindMemberProfile(uid, originalName, label, avatar) {
    function display(profile) {
        label.textContent = profile?.nickname || originalName;
        showAvatar(avatar, profile?.photo, label.textContent);
    }
    display(null);
    memberProfileListeners.push(watch(db.ref('profiles').child(uid),
        snap => display(snap.val()), () => display(null)));
}

function updateProfilePreview() {
    const preview = el('profile-preview');
    preview.hidden = Boolean(photoCrop);
    el('profile-crop').hidden = !photoCrop;
    if (!photoCrop) showAvatar(preview, draftPhoto, el('profile-nickname').value || auth?.currentUser?.displayName || '');
    el('profile-remove').hidden = !photoCrop && !draftPhoto;
    const nickname = el('profile-nickname').value.trim();
    el('profile-save').hidden = !photoCrop && draftPhoto === (savedProfile.photo || '') &&
        nickname === (savedProfile.nickname || '');
}

function resetProfileEditor() {
    profileRevision++;
    el('profile-dialog').close();
    savedProfile = {};
    draftPhoto = '';
    photoCrop = photoDrag = null;
    el('profile-form').reset();
    updateProfilePreview();
    el('profile-feedback').textContent = '';
}

function profileBusy(busy) {
    for (const id of ['profile-file', 'profile-nickname', 'profile-remove', 'profile-save', 'profile-zoom']) el(id).disabled = busy;
}

async function openProfileEditor() {
    const user = auth.currentUser;
    if (!user) return;
    resetProfileEditor();
    const revision = profileRevision;
    profileBusy(true);
    el('profile-remove').hidden = true;
    el('profile-dialog').showModal();
    el('profile-feedback').textContent = 'Caricamento…';
    try {
        const snap = await db.ref('profiles').child(user.uid).once('value');
        if (revision !== profileRevision) return;
        savedProfile = snap.val() || {};
        draftPhoto = savedProfile.photo || '';
        el('profile-nickname').value = savedProfile.nickname || '';
        updateProfilePreview();
        el('profile-feedback').textContent = '';
        profileBusy(false);
    } catch {
        if (revision === profileRevision) el('profile-feedback').textContent = 'Caricamento non riuscito. Riapri il profilo per riprovare.';
    }
}

async function loadProfilePhoto(file) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
        throw new Error('Scegli una foto JPEG, PNG o WebP.');
    const url = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
    } finally {
        URL.revokeObjectURL(url);
    }
}

function drawProfileCrop() {
    const canvas = el('profile-canvas');
    const size = canvas.width;
    const {image, zoom} = photoCrop;
    const scale = size * zoom / Math.min(image.naturalWidth, image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const limitX = Math.max(0, (width - size) / 2);
    const limitY = Math.max(0, (height - size) / 2);
    photoCrop.x = Math.max(-limitX, Math.min(limitX, photoCrop.x));
    photoCrop.y = Math.max(-limitY, Math.min(limitY, photoCrop.y));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, size, size);
    context.drawImage(image, (size - width) / 2 + photoCrop.x, (size - height) / 2 + photoCrop.y, width, height);
}

function initProfileEditor() {
    const canvas = el('profile-canvas');
    const zoom = el('profile-zoom');
    zoom.oninput = () => {
        if (!photoCrop) return;
        const nextZoom = zoom.valueAsNumber;
        photoCrop.x *= nextZoom / photoCrop.zoom;
        photoCrop.y *= nextZoom / photoCrop.zoom;
        photoCrop.zoom = nextZoom;
        drawProfileCrop();
    };
    canvas.onpointerdown = event => {
        if (!photoCrop || zoom.disabled || photoDrag || event.button !== 0) return;
        photoDrag = {id: event.pointerId, x: event.clientX, y: event.clientY};
        canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = event => {
        if (!photoCrop || zoom.disabled || photoDrag?.id !== event.pointerId) return;
        const scale = canvas.width / canvas.getBoundingClientRect().width;
        photoCrop.x += (event.clientX - photoDrag.x) * scale;
        photoCrop.y += (event.clientY - photoDrag.y) * scale;
        photoDrag.x = event.clientX;
        photoDrag.y = event.clientY;
        drawProfileCrop();
    };
    canvas.onlostpointercapture = event => {
        if (photoDrag?.id === event.pointerId) photoDrag = null;
    };
    canvas.onkeydown = event => {
        if (!photoCrop || zoom.disabled) return;
        const offset = {ArrowLeft: [-4, 0], ArrowRight: [4, 0], ArrowUp: [0, -4], ArrowDown: [0, 4]}[event.key];
        if (!offset) return;
        event.preventDefault();
        photoCrop.x += offset[0];
        photoCrop.y += offset[1];
        drawProfileCrop();
    };
    document.querySelectorAll('.open-profile').forEach(button => { button.onclick = openProfileEditor; });
    el('profile-close').onclick = resetProfileEditor;
    el('profile-dialog').oncancel = event => { event.preventDefault(); resetProfileEditor(); };
    el('profile-nickname').oninput = updateProfilePreview;
    el('profile-remove').onclick = () => {
        photoCrop = photoDrag = null;
        draftPhoto = '';
        el('profile-file').value = '';
        updateProfilePreview();
    };
    el('profile-file').onchange = async event => {
        const file = event.target.files[0];
        if (!file) return;
        event.target.value = '';
        const revision = profileRevision;
        profileBusy(true);
        try {
            const image = await loadProfilePhoto(file);
            if (revision !== profileRevision) return;
            photoCrop = {image, zoom: 1, x: 0, y: 0};
            zoom.min = Math.min(image.naturalWidth, image.naturalHeight) / Math.max(image.naturalWidth, image.naturalHeight);
            zoom.value = '1';
            drawProfileCrop();
            updateProfilePreview();
            el('profile-feedback').textContent = '';
        } catch {
            if (revision === profileRevision) el('profile-feedback').textContent = 'Foto non leggibile. Scegli un file JPEG, PNG o WebP.';
        } finally {
            if (revision === profileRevision) profileBusy(false);
        }
    };
    el('profile-form').onsubmit = async event => {
        event.preventDefault();
        const uid = auth.currentUser?.uid;
        if (!uid || el('profile-save').disabled || el('profile-save').hidden) return;
        const revision = profileRevision;
        const nickname = el('profile-nickname').value.trim();
        const changes = {};
        if (nickname !== (savedProfile.nickname || '')) changes.nickname = nickname || null;
        profileBusy(true);
        try {
            const photo = photoCrop ? canvas.toDataURL('image/jpeg', 0.8) : draftPhoto;
            if (photo !== (savedProfile.photo || '')) changes.photo = photo || null;
            if (Object.keys(changes).length) await db.ref('profiles').child(uid).update(changes);
            if (revision !== profileRevision) return;
            savedProfile = {nickname, photo};
            draftPhoto = photo;
            photoCrop = photoDrag = null;
            updateProfilePreview();
            el('profile-feedback').textContent = 'Profilo salvato.';
        } catch {
            if (revision === profileRevision) el('profile-feedback').textContent = 'Salvataggio non riuscito. Riprova.';
        } finally {
            if (revision === profileRevision) profileBusy(false);
        }
    };
}
