package uz.resto.staff;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.widget.LinearLayout;
import android.widget.Switch;
import android.widget.TextView;
import java.util.Collections;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import org.json.JSONArray;
import org.webrtc.*;

final class VoiceCalls {
    static final int MICROPHONE_REQUEST=42;
    private static boolean initialized;
    private final Activity activity;
    private final AudioManager audio;
    private final Vibrator vibration;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService network=Executors.newSingleThreadExecutor();
    private final Runnable polling=this::poll;
    private Api api;
    private AlertDialog incoming;
    private AlertDialog inCall;
    private TextView message;
    private Ringtone ring;
    private long callId;
    private long dismissedId;
    private long generation;
    private String offer;
    private List<PeerConnection.IceServer> ice=Collections.emptyList();
    private boolean foreground, pollingNow, sentAnswer, canSend, audioConfigured;
    private int previousMode;
    private boolean previousSpeaker;
    private PeerConnectionFactory factory;
    private PeerConnection peer;
    private AudioSource microphone;
    private AudioTrack track;

    VoiceCalls(Activity activity) {
        this.activity=activity;
        this.audio=(AudioManager)activity.getSystemService(Context.AUDIO_SERVICE);
        this.vibration=(Vibrator)activity.getSystemService(Context.VIBRATOR_SERVICE);
    }

    void bind(Api session) {
        if (session==api) return;
        if (callId!=0) finishCall(true);
        dismissedId=0;
        api=session;
        if (foreground) poll();
    }

    void start() { foreground=true; poll(); }

    void pause() {
        foreground=false;
        main.removeCallbacks(polling);
        if (peer==null) silence();
    }

    void destroy() {
        main.removeCallbacks(polling);
        finishCall(true);
        if (factory!=null) factory.dispose();
        api=null;
        network.shutdown();
    }

    private void poll() {
        if ((!foreground && peer==null) || api==null || pollingNow) return;
        main.removeCallbacks(polling);
        Api session=api;
        pollingNow=true;
        network.execute(()->{
            JSONObject call=null;
            boolean ok=false;
            try {
                call=session.get("/v1/voice/inbox").optJSONObject("call");
                ok=true;
            } catch (Api.Rejected error) {
                if (error.status==401) ok=true;
            } catch (Exception ignored) {}
            final JSONObject received=call;
            final boolean reached=ok;
            main.post(()->{
                pollingNow=false;
                if (activity.isDestroyed() || session!=api) {
                    if (!activity.isDestroyed() && foreground) poll();
                    return;
                }
                if (reached && (foreground || peer!=null)) update(received);
                if (foreground || peer!=null) main.postDelayed(polling,1500);
            });
        });
    }

    private void update(JSONObject call) {
        if (call==null) {
            if (callId!=0) finishCall(false);
            dismissedId=0;
            return;
        }
        long id=call.optLong("id");
        if (id==callId || id==dismissedId || !foreground || !"ringing".equals(call.optString("state"))) return;
        finishCall(false);
        callId=id;
        offer=call.optString("offer");
        ice=new ArrayList<>();
        JSONArray servers=call.optJSONArray("iceServers");
        if (servers!=null) {
            for (int i=0;i<servers.length();i++) {
                JSONObject item=servers.optJSONObject(i);
                if (item==null || item.optString("urls").isEmpty()) continue;
                ice.add(PeerConnection.IceServer.builder(item.optString("urls"))
                    .setUsername(item.optString("username")).setPassword(item.optString("credential")).createIceServer());
            }
        }
        incoming=new AlertDialog.Builder(activity).setTitle(R.string.voice_incoming)
            .setMessage(call.optString("caller"))
            .setPositiveButton(R.string.voice_answer,(dialog,which)->accept())
            .setNegativeButton(R.string.voice_decline,(dialog,which)->finishCall(true))
            .setOnCancelListener(dialog->finishCall(true)).show();
        ring=RingtoneManager.getRingtone(activity,RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
        if (audio.getRingerMode()==AudioManager.RINGER_MODE_NORMAL && ring!=null) ring.play();
        if (audio.getRingerMode()==AudioManager.RINGER_MODE_VIBRATE && vibration!=null && vibration.hasVibrator()) {
            vibration.vibrate(VibrationEffect.createWaveform(new long[]{0,350,400,350},-1));
        }
    }

    private void silence() {
        if (ring!=null) ring.stop();
        if (vibration!=null) vibration.cancel();
    }

    private void accept() {
        silence();
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},MICROPHONE_REQUEST);
        } else startPeer();
    }

    void microphoneResult(boolean granted) {
        if (callId==0 || peer!=null) return;
        if (granted) startPeer();
        else finishCall(true);
    }

    private void startPeer() {
        final long attempt=++generation;
        try {
            if (!initialized) {
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(activity)
                    .setEnableInternalTracer(false).createInitializationOptions());
                initialized=true;
            }
            if (factory==null) factory=PeerConnectionFactory.builder().createPeerConnectionFactory();
            PeerConnection.RTCConfiguration configuration=new PeerConnection.RTCConfiguration(ice);
            configuration.sdpSemantics=PeerConnection.SdpSemantics.UNIFIED_PLAN;
            peer=factory.createPeerConnection(configuration,new PeerConnection.Observer() {
                public void onSignalingChange(PeerConnection.SignalingState state) {}
                public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}
                public void onIceConnectionReceivingChange(boolean receiving) {}
                public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
                    if (state==PeerConnection.IceGatheringState.COMPLETE) main.post(()->sendAnswer(attempt));
                }
                public void onIceCandidate(IceCandidate candidate) {}
                public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
                public void onAddStream(MediaStream stream) {}
                public void onRemoveStream(MediaStream stream) {}
                public void onDataChannel(DataChannel channel) {}
                public void onRenegotiationNeeded() {}
                public void onConnectionChange(PeerConnection.PeerConnectionState state) {
                    main.post(()->{
                        if (attempt!=generation || message==null) return;
                        if (state==PeerConnection.PeerConnectionState.CONNECTED) message.setText(R.string.voice_connected);
                        if (state==PeerConnection.PeerConnectionState.FAILED) fail(attempt);
                    });
                }
            });
            if (peer==null) throw new IllegalStateException("Peer unavailable");
            previousMode=audio.getMode();
            previousSpeaker=audio.isSpeakerphoneOn();
            audioConfigured=true;
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            microphone=factory.createAudioSource(new MediaConstraints());
            track=factory.createAudioTrack("resto-audio",microphone);
            peer.addTrack(track,Collections.singletonList("resto"));
            showCall();
            peer.setRemoteDescription(new Sdp() {
                @Override public void onSetSuccess() { main.post(()->createAnswer(attempt)); }
            },new SessionDescription(SessionDescription.Type.OFFER,offer));
        } catch(Exception | LinkageError failure) { fail(attempt); }
    }

    private void createAnswer(long attempt) {
        if (attempt!=generation || peer==null) return;
        peer.createAnswer(new Sdp() {
            @Override public void onCreateSuccess(SessionDescription answer) {
                main.post(()->{
                    if (attempt!=generation || peer==null) return;
                    peer.setLocalDescription(new Sdp() {
                        @Override public void onSetSuccess() {
                            main.post(()->{
                                if (attempt!=generation || peer==null) return;
                                canSend=true;
                                if (peer.iceGatheringState()==PeerConnection.IceGatheringState.COMPLETE) sendAnswer(attempt);
                                else main.postDelayed(()->sendAnswer(attempt),5000);
                            });
                        }
                    },answer);
                });
            }
        },new MediaConstraints());
    }

    private void sendAnswer(long attempt) {
        if (attempt!=generation || peer==null || !canSend || sentAnswer || peer.getLocalDescription()==null) return;
        sentAnswer=true;
        send("/v1/voice/answer",callId,peer.getLocalDescription().description,attempt);
    }

    private void send(String route,long id,String answer,long attempt) {
        Api session=api;
        if (session==null) return;
        network.execute(()->{
            try {
                JSONObject payload=new JSONObject().put("id",id);
                if (answer!=null) payload.put("answer",answer);
                session.post(route,payload);
            } catch(Exception failure) {
                if (answer!=null) main.post(()->fail(attempt));
            }
        });
    }

    private void showCall() {
        LinearLayout content=new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding=Math.round(20*activity.getResources().getDisplayMetrics().density);
        content.setPadding(padding,padding,padding,padding);
        message=new TextView(activity);
        message.setText(R.string.voice_connecting);
        content.addView(message);
        Switch mute=new Switch(activity);
        mute.setText(R.string.voice_mute);
        mute.setOnCheckedChangeListener((button,checked)->{ if (track!=null) track.setEnabled(!checked); });
        content.addView(mute);
        Switch speaker=new Switch(activity);
        speaker.setText(R.string.voice_speaker);
        speaker.setChecked(audio.isSpeakerphoneOn());
        speaker.setOnCheckedChangeListener((button,checked)->audio.setSpeakerphoneOn(checked));
        content.addView(speaker);
        inCall=new AlertDialog.Builder(activity).setTitle(R.string.voice_incoming).setView(content)
            .setPositiveButton(R.string.voice_end,(dialog,which)->finishCall(true))
            .setOnCancelListener(dialog->finishCall(true)).show();
    }

    private void fail(long attempt) {
        if (attempt!=generation) return;
        finishCall(true);
        if (foreground && !activity.isDestroyed()) new AlertDialog.Builder(activity)
            .setMessage(R.string.voice_failed).setPositiveButton(android.R.string.ok,null).show();
    }

    private void finishCall(boolean notify) {
        long id=callId;
        if (id!=0) dismissedId=id;
        generation++;
        callId=0;
        sentAnswer=canSend=false;
        silence();
        ring=null;
        if (incoming!=null) incoming.dismiss();
        if (inCall!=null) inCall.dismiss();
        incoming=inCall=null;
        message=null;
        if (peer!=null) { peer.dispose(); peer=null; }
        if (track!=null) { track.dispose(); track=null; }
        if (microphone!=null) { microphone.dispose(); microphone=null; }
        if (audioConfigured) {
            audio.setSpeakerphoneOn(previousSpeaker);
            audio.setMode(previousMode);
            audioConfigured=false;
        }
        if (notify && id!=0) send("/v1/voice/end",id,null,generation);
    }

    private class Sdp implements SdpObserver {
        private final long attempt=generation;
        public void onCreateSuccess(SessionDescription description) {}
        public void onSetSuccess() {}
        public void onCreateFailure(String error) { main.post(()->fail(attempt)); }
        public void onSetFailure(String error) { main.post(()->fail(attempt)); }
    }
}
