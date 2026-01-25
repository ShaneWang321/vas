
var janus = null;
var sipcall = null;
var opaqueId = "siptest-" + Janus.randomString(12);

var incoming = null;

$(document).ready(function () {
    // Check if libraries are loaded
    if (!window.Janus) {
        alert("Janus library not loaded!");
        return;
    }

    $('#btn-init').click(initJanus);
    $('#btn-register').click(registerSIP);
    $('#btn-call').click(makeCall);
    $('#btn-hangup').click(doHangup);
    $('#btn-backspace').click(function () {
        var n = $('#peer-num').val();
        $('#peer-num').val(n.slice(0, -1));
    });
    $('#chk-mute').change(toggleMute);
});

function initJanus() {
    var turnUrl = $('#turn-url').val();
    var turnUser = $('#turn-user').val();
    var turnPass = $('#turn-pass').val();

    var myIceServers = [];
    if (turnUrl && turnPass) {
        // Generate Time-Limited Credentials
        // Expiry: 24 hours from now
        var timestamp = Math.floor(Date.now() / 1000) + 24 * 3600;
        var turnUsername = timestamp + ":" + turnUser;
        var turnPassword = CryptoJS.HmacSHA1(turnUsername, turnPass).toString(CryptoJS.enc.Base64);

        console.log("Generated TURN Credentials:");
        console.log("Username:", turnUsername);
        console.log("Password:", turnPassword);

        myIceServers.push({
            urls: turnUrl,
            username: turnUsername,
            credential: turnPassword
        });
    }

    Janus.init({
        debug: "all", callback: function () {
            if (!Janus.isWebrtcSupported()) {
                bootbox.alert("No WebRTC support... ");
                return;
            }

            janus = new Janus({
                server: server,
                iceServers: myIceServers.length > 0 ? myIceServers : iceServers,
                success: function () {
                    // Attach to SIP plugin
                    janus.attach({
                        plugin: "janus.plugin.sip",
                        opaqueId: opaqueId,
                        success: function (pluginHandle) {
                            sipcall = pluginHandle;
                            Janus.log("Plugin attached! (" + sipcall.getPlugin() + ", id=" + sipcall.getId() + ")");

                            // UI Updates
                            $('#init-section').hide();
                            $('#register-section').removeClass('hide');
                            toastr.success("Janus Initialized");
                        },
                        error: function (error) {
                            Janus.error("  -- Error attaching plugin...", error);
                            bootbox.alert("Error attaching plugin... " + error);
                        },
                        onmessage: function (msg, jsep) {
                            Janus.debug(" ::: Got a message :::", msg);
                            var error = msg["error"];
                            if (error) {
                                if (incoming) {
                                    incoming.modal('hide');
                                    incoming = null;
                                }
                                bootbox.alert(error);
                                return;
                            }

                            var result = msg["result"];
                            if (result && result["event"]) {
                                var event = result["event"];
                                if (event === 'registered') {
                                    toastr.success("Registered as " + result["username"]);
                                    $('#reg-status').removeClass('label-default').addClass('label-success').text("Registered");
                                    $('#register-section').hide();
                                    $('#call-section').removeClass('hide');
                                } else if (event === 'registration_failed') {
                                    toastr.error("Registration failed: " + result["code"] + " " + result["reason"]);
                                    $('#btn-register').removeAttr('disabled');
                                } else if (event === 'calling') {
                                    showCallStatus("Calling...");
                                } else if (event === 'incomingcall') {
                                    handleIncomingCall(msg, jsep);
                                } else if (event === 'accepted') {
                                    showCallStatus("In Call");
                                    $('#btn-call').attr('disabled', true);
                                    $('#btn-hangup').removeAttr('disabled');
                                    if (jsep) {
                                        sipcall.handleRemoteJsep({ jsep: jsep });
                                    }
                                } else if (event === 'hangup') {
                                    showCallStatus("Hung up (" + result["reason"] + ")");
                                    resetCallUI();
                                    if (incoming) {
                                        incoming.modal('hide');
                                        incoming = null;
                                    }
                                } else if (event === 'progress') {
                                    if (jsep) {
                                        sipcall.handleRemoteJsep({ jsep: jsep });
                                    }
                                }
                            }
                        },
                        onremotestream: function (stream) {
                            Janus.debug("Got remote stream", stream);
                            // In a real SIP video call we might attach video, but for now just audio or generic
                            // We used <audio> tag in HTML
                            var audioEl = document.getElementById('remote-audio');
                            Janus.attachMediaStream(audioEl, stream);
                        },
                        oncleanup: function () {
                            Janus.log("Cleanup notification");
                            resetCallUI();
                        }
                    });
                },
                error: function (error) {
                    Janus.error(error);
                    bootbox.alert(error, function () {
                        window.location.reload();
                    });
                },
                destroyed: function () {
                    window.location.reload();
                }
            });
        }
    });
}

function registerSIP() {
    var sipServer = $('#sip-server').val();
    var sipUser = $('#sip-user').val();
    var sipPass = $('#sip-pass').val();
    var dispName = $('#sip-name').val();

    if (!sipServer || !sipUser) {
        toastr.warning("Please fill SIP Server and Identity");
        return;
    }

    var register = {
        request: "register",
        username: sipUser,
        secret: sipPass,
        display_name: dispName,
        proxy: sipServer
    };

    // Check if user (identity) is valid SIP URI
    if (sipUser.indexOf("sip:") !== 0 && sipUser.indexOf("sips:") !== 0) {
        // Try to be smart? No, just warn
        // Actually the plugin needs valid URI usually
    }

    sipcall.send({ message: register });
    $('#btn-register').attr('disabled', true);
}

function makeCall() {
    var number = $('#peer-num').val();
    if (!number) {
        toastr.warning("Enter a number");
        return;
    }

    // Check if valid SIP URI, if not, prepend sip: and append domain if we knew it?
    // siptest.js requires full URI usually.
    if (number.indexOf("sip:") === -1) {
        // Just a number? try to use the domain from registration?
        // For now, assume user types full URI or we might need to be smarter.
        // Prompt implies "Input Number", often in PBX you dial extension.
        // Let's assume we might need to append domain if not present.
        // But for safety, let's just send what user types, or prepend 'sip:'
        if (number.indexOf("@") === -1) {
            // Try to guess domain from my identity
            var myId = $('#sip-user').val(); // e.g. sip:1000@1.2.3.4
            if (myId.indexOf("@") > 0) {
                var domain = myId.split('@')[1];
                number = "sip:" + number + "@" + domain;
            }
        } else {
            number = "sip:" + number;
        }
    }

    // Call
    sipcall.createOffer({
        media: { audio: true, video: false },
        success: function (jsep) {
            var body = { request: "call", uri: number };
            sipcall.send({ message: body, jsep: jsep });
        },
        error: function (error) {
            bootbox.alert("WebRTC error... " + error.message);
        }
    });

    showCallStatus("Dialing...");
    $('#btn-call').attr('disabled', true);
    $('#btn-hangup').removeAttr('disabled');
}

function doHangup() {
    var hangup = { request: "hangup" };
    sipcall.send({ message: hangup });
    sipcall.hangup();
    resetCallUI();
}

function dtmf(char) {
    if (!sipcall) return;
    // Update display
    var cur = $('#peer-num').val();

    // If we are NOT in a call, typing adds to input
    // If we ARE in a call, we send DTMF
    // How to know if in call?
    var inCall = $('#btn-hangup').is(':enabled');

    if (inCall) {
        sipcall.dtmf({ dtmf: { tones: char } });
        // Optional: play sound?
    } else {
        $('#peer-num').val(cur + char);
    }
}

function toggleMute() {
    var muted = $('#chk-mute').is(':checked');
    if (sipcall) {
        var configure = { request: "configure", audio: !muted };
        // Wait, standard Janus 'configure' usually turns on/off media?
        // Or is it mute? 
        // siptest.js didn't show mute. 
        // janus.js handle.muteAudio() is client side mute (stops sending packets).
        // Let's use handle.muteAudio()
        if (muted)
            sipcall.muteAudio();
        else
            sipcall.unmuteAudio();
    }
}

function handleIncomingCall(msg, jsep) {
    var callId = msg["call_id"];
    var username = msg["result"]["username"];

    incoming = bootbox.dialog({
        message: "Incoming call from " + username + "!",
        title: "Incoming call",
        closeButton: false,
        buttons: {
            success: {
                label: "Answer",
                className: "btn-success",
                callback: function () {
                    incoming = null;
                    sipcall.createAnswer({
                        jsep: jsep,
                        media: { audio: true, video: false },
                        success: function (jsep) {
                            var body = { request: "accept" };
                            sipcall.send({ message: body, jsep: jsep });
                            showCallStatus("In Call");
                            $('#btn-call').attr('disabled', true);
                            $('#btn-hangup').removeAttr('disabled');
                        },
                        error: function (error) {
                            Janus.error("WebRTC error:", error);
                        }
                    });
                }
            },
            danger: {
                label: "Decline",
                className: "btn-danger",
                callback: function () {
                    incoming = null;
                    var body = { request: "decline" };
                    sipcall.send({ message: body });
                }
            }
        }
    });
}

function showCallStatus(status) {
    $('#call-status-msg').removeClass('hide').text(status).show();
}

function resetCallUI() {
    $('#call-status-msg').addClass('hide');
    $('#btn-call').removeAttr('disabled');
    $('#btn-hangup').attr('disabled', true);
}
