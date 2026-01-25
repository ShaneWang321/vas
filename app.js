document.addEventListener('DOMContentLoaded', () => {
    // UI Elements
    const callBtn = document.getElementById('callBtn');
    const btnText = document.getElementById('btnText');
    const statusBadge = document.getElementById('status');
    const settingsTrigger = document.getElementById('settingsTrigger');
    const settingsModal = document.getElementById('settingsModal');
    const closeSettings = document.getElementById('closeSettings');
    const settingsForm = document.getElementById('settingsForm');
    const remoteAudio = document.getElementById('remoteAudio');

    // State
    let janus = null;
    let sipcall = null;
    let isCalling = false;
    let settings = {};

    // Load Settings
    const loadSettings = () => {
        const saved = localStorage.getItem('janus_sip_settings');
        if (saved) {
            settings = JSON.parse(saved);
            Object.keys(settings).forEach(key => {
                const input = document.getElementById(key);
                if (input) input.value = settings[key];
            });
        }
    };

    const saveSettings = (e) => {
        e.preventDefault();
        const formData = new FormData(settingsForm);
        formData.forEach((value, key) => {
            settings[key] = value;
        });
        localStorage.setItem('janus_sip_settings', JSON.stringify(settings));
        hideModal();
        updateStatus('Settings saved');
    };

    // Modal logic
    const showModal = () => settingsModal.style.display = 'flex';
    const hideModal = () => settingsModal.style.display = 'none';

    settingsTrigger.onclick = showModal;
    closeSettings.onclick = hideModal;
    settingsForm.onsubmit = saveSettings;

    // Status helper
    const updateStatus = (text, type = '') => {
        statusBadge.textContent = text;
        statusBadge.className = 'status-badge ' + type;
        console.log(`[Status] ${text}`);
    };

    // Janus Logic
    const initJanus = async () => {
        return new Promise((resolve, reject) => {
            Janus.init({
                debug: ["error"], // Keep Janus internal noise to a minimum
                callback: () => resolve()
            });
        });
    };

    const getTurnCredentials = async (api) => {
        if (!api) return null;
        try {
            updateStatus('Fetching TURN credentials...');
            const res = await fetch(api);
            return await res.json();
        } catch (e) {
            console.error('Failed to fetch TURN creds', e);
            return null;
        }
    };

    const cleanup = () => {
        if (janus) {
            janus.destroy();
        }
        janus = null;
        sipcall = null;
        isCalling = false;
        btnText.textContent = 'CALL';
        callBtn.classList.remove('hanging-up');
        updateStatus('Ready to connect');
    };

    const startCallFlow = async () => {
        if (!settings.janusServer || !settings.sipUri || !settings.sipPassword || !settings.callee) {
            updateStatus('Please configure settings first', 'error');
            showModal();
            return;
        }

        try {
            isCalling = true;
            btnText.textContent = 'STOP';
            callBtn.classList.add('hanging-up');
            updateStatus('Initializing...');

            await initJanus();

            let iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
            const turnCreds = await getTurnCredentials(settings.turnAuthApi);
            if (turnCreds) {
                let urls = [];
                if (settings.turnUrls) {
                    urls = settings.turnUrls.split(',').map(u => u.trim());
                } else if (turnCreds.urls) {
                    urls = Array.isArray(turnCreds.urls) ? turnCreds.urls : [turnCreds.urls];
                }

                if (urls.length > 0) {
                    iceServers.unshift({
                        urls: urls,
                        username: turnCreds.username,
                        credential: turnCreds.credential
                    });
                }
            }

            janus = new Janus({
                server: settings.janusServer,
                iceServers: iceServers,
                success: () => {
                    janus.attach({
                        plugin: "janus.plugin.sip",
                        success: (handle) => {
                            sipcall = handle;
                            updateStatus('Registering...');

                            // SIP Register
                            const register = {
                                request: "register",
                                username: settings.sipUri,
                                secret: settings.sipPassword,
                                proxy: "sip:" + settings.sipUri.split('@')[1]
                            };
                            sipcall.send({ message: register });
                        },
                        error: (err) => {
                            updateStatus('Plugin error: ' + err, 'error');
                            cleanup();
                        },
                        onmessage: (msg, jsep) => {
                            const event = msg?.result?.event;
                            const error = msg?.error;

                            if (error) {
                                updateStatus('Error: ' + error, 'error');
                                cleanup();
                                return;
                            }

                            if (event === 'registered') {
                                updateStatus('Calling...');
                                sipcall.createOffer({
                                    media: { audio: true, video: false },
                                    success: (jsep) => {
                                        const body = { request: "call", uri: settings.callee };
                                        sipcall.send({ message: body, jsep: jsep });
                                    },
                                    error: (err) => {
                                        updateStatus('WebRTC error: ' + err, 'error');
                                        cleanup();
                                    }
                                });
                            } else if (event === 'accepted') {
                                updateStatus('Connected', 'active');
                            } else if (event === 'hangup') {
                                updateStatus('Call hung up');
                                cleanup();
                            }

                            if (jsep) {
                                sipcall.handleRemoteJsep({ jsep: jsep });
                            }
                        },
                        onremotestream: (stream) => {
                            Janus.attachMediaStream(remoteAudio, stream);
                        },
                        oncleanup: () => {
                            updateStatus('Cleaned up');
                        }
                    });
                },
                error: (err) => {
                    updateStatus('Janus error: ' + err, 'error');
                    cleanup();
                },
                destroyed: () => {
                    console.log('Janus destroyed');
                }
            });

        } catch (e) {
            updateStatus('Critical error: ' + e, 'error');
            cleanup();
        }
    };

    callBtn.onclick = () => {
        if (isCalling) {
            cleanup();
        } else {
            startCallFlow();
        }
    };

    loadSettings();
});
