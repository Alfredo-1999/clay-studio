const assert = require('assert');
const fs = require('fs');

let deleteCalledCount = 0;
let alertMessages = [];

const mockQuery = {
    where() { return this; },
    orderBy() { return this; },
    doc() { return this; },
    onSnapshot() { return () => {}; },
    async get() { return { exists: false, docs: [], empty: true }; },
    async set() {},
    async update() {},
    async delete() { deleteCalledCount += 1; },
    async add() {}
};
const mockDb = { collection: () => mockQuery };
const mockAuth = { onAuthStateChanged() {}, currentUser: null };
const mockFirestore = Object.assign(() => mockDb, {
    FieldValue: { serverTimestamp: () => null }
});

const mockNavActions = { innerHTML: '' };
const mockNavLinks = { innerHTML: '' };
const mockDesignModal = {
    id: 'design-modal',
    innerHTML: '',
    classList: { add() {}, remove() {} },
    onclick: null
};

global.window = {
    clientBookings: [],
    clientGallery: [],
    isGalleryReleased: false,
    addEventListener() {}
};
global.document = {
    body: { appendChild() {} },
    head: { appendChild() {} },
    querySelector: (sel) => {
        if (sel === '.nav-actions') return mockNavActions;
        if (sel === '.nav-links') return mockNavLinks;
        return null;
    },
    querySelectorAll: () => [],
    getElementById: (id) => (id === 'design-modal' ? mockDesignModal : null),
    createElement: () => ({ className: '', innerHTML: '', style: {}, querySelector: () => null, remove() {} }),
    addEventListener() {}
};
global.alert = (msg) => { alertMessages.push(msg); };
global.confirm = () => true;
global.localStorage = { getItem: () => null };
global.firebase = {
    apps: [{}],
    firestore: mockFirestore,
    storage: () => ({}),
    auth: () => mockAuth
};

const appCode = fs.readFileSync('app.js', 'utf8');
const testHarness = eval(`(async () => {
${appCode}
db = mockDb;
currentUserProfile = { uid: 'client-1', name: 'Test', role: 'client' };
const dashboard = routes['client-dashboard']();
const bookingPage = routes.booking();

const runRoleSuite = async (profile) => {
    currentUserProfile = profile;
    mockNavActions.innerHTML = '';
    mockNavLinks.innerHTML = '';
    mockDesignModal.innerHTML = '';
    deleteCalledCount = 0;
    alertMessages = [];

    updateNavbar();
    openDesignModal(defaultGraphicDesigns[0].id);
    await adminQuickDeleteDesign('design-1', 'Demo');

    return {
        navActions: mockNavActions.innerHTML,
        navLinks: mockNavLinks.innerHTML,
        modalHTML: mockDesignModal.innerHTML,
        deleteCalledCount,
        alertMessages: [...alertMessages]
    };
};

return {
    dashboard,
    bookingPage,
    admin: await runRoleSuite({ uid: 'admin-1', name: 'Admin', role: 'admin' }),
    client: await runRoleSuite({ uid: 'client-1', name: 'Cliente', role: 'client' }),
    photographer: await runRoleSuite({ uid: 'photo-1', name: 'Fotógrafo', role: 'photographer' })
};
})()`);

testHarness.then((res) => {
    assert(res.dashboard.includes('Mis Reservas'));
    assert(res.dashboard.includes('Portafolio de Diseño Gráfico'));

    assert(res.bookingPage.includes('America/Caracas'));
    assert(res.bookingPage.includes('08:00–19:00'));
    assert(res.bookingPage.includes('1 hora'));
    assert(res.bookingPage.includes('4 horas'));
    assert(res.bookingPage.includes('No hay fotógrafos disponibles para reservar en este momento.'));
    assert(res.bookingPage.includes('id="confirm-booking-button"') && res.bookingPage.includes('disabled'));
    assert(!res.bookingPage.includes('Junio 2026'));
    assert(!res.bookingPage.includes('20:00'));

    // 1. Administrador: ve opciones admin, botón Eliminar y puede ejecutar adminQuickDeleteDesign
    assert(res.admin.navActions.includes('admin.html'));
    assert(res.admin.modalHTML.includes('Opciones de Administrador'));
    assert(res.admin.modalHTML.includes('adminQuickDeleteDesign'));
    assert.strictEqual(res.admin.deleteCalledCount, 1);

    // 2. Usuario normal (cliente): NO ve panel admin, NO ve botón Eliminar y NO puede ejecutar adminQuickDeleteDesign
    assert(!res.client.navActions.includes('admin.html'));
    assert(!res.client.navLinks.includes('admin.html'));
    assert(!res.client.modalHTML.includes('Opciones de Administrador'));
    assert(!res.client.modalHTML.includes('adminQuickDeleteDesign'));
    assert.strictEqual(res.client.deleteCalledCount, 0);
    assert(res.client.alertMessages.some((m) => m.includes('Acceso denegado')));

    // 3. Fotógrafo: ve su agenda, NO ve panel admin, NO ve botón Eliminar y NO puede ejecutar adminQuickDeleteDesign
    assert(res.photographer.navLinks.includes('photographer.html'));
    assert(!res.photographer.navActions.includes('admin.html'));
    assert(!res.photographer.navLinks.includes('admin.html'));
    assert(!res.photographer.modalHTML.includes('Opciones de Administrador'));
    assert(!res.photographer.modalHTML.includes('adminQuickDeleteDesign'));
    assert.strictEqual(res.photographer.deleteCalledCount, 0);
    assert(res.photographer.alertMessages.some((m) => m.includes('Acceso denegado')));

    // 4. Guardas de acceso en páginas HTML de administración
    const adminHtml = fs.readFileSync('admin.html', 'utf8');
    const adminPhotographersHtml = fs.readFileSync('admin_fotografos.html', 'utf8');
    assert(adminHtml.includes('id="app-container" style="display: none;'));
    assert(adminHtml.includes("user.role !== 'admin'"));
    assert(adminPhotographersHtml.includes("currentUser.role !== 'admin'"));

    console.log('Pruebas de panel de cliente, calendario y permisos por rol (admin, cliente, fotógrafo): OK');
}).catch((err) => {
    console.error(err);
    process.exit(1);
});
