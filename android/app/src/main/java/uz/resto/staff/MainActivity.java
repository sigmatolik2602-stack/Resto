package uz.resto.staff;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Runnable timer = this::refresh;
    private SharedPreferences prefs;
    private Session session;
    private VoiceCalls voice;
    private Api api;
    private JSONArray tables = new JSONArray();
    private JSONArray drafts = new JSONArray();
    private boolean canPay, active, busy, authorized = true;
    private TextView status;
    private GridLayout grid;
    private int background, surface, text, muted;
    private final int accent = Color.rgb(106,222,172);

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        prefs = getSharedPreferences("resto",MODE_PRIVATE);
        session = new Session(prefs);
        voice = new VoiceCalls(this);
        boolean dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES;
        background = Color.parseColor(dark ? "#0F1720" : "#F3F7F5");
        surface = Color.parseColor(dark ? "#1B2834" : "#FFFFFF");
        text = Color.parseColor(dark ? "#EFF5F3" : "#102C25");
        muted = Color.parseColor(dark ? "#B3C4CD" : "#48645C");
        try {
            String saved = session.token();
            if (saved != null) {
                api = new Api(prefs.getString("server",""),saved,prefs.getString("pin",null));
                tables = new JSONArray(prefs.getString("tables","[]"));
                drafts = new JSONArray(prefs.getString("drafts","[]"));
                canPay = prefs.getBoolean("canPay",false);
            }
        } catch (Exception failure) { session.clear(); api = null; }
        voice.bind(api);
        if (api == null) setup(); else dashboard();
    }

    @Override protected void onResume() { super.onResume(); active = true; voice.start(); if (api != null) refresh(); }
    @Override protected void onPause() { active = false; voice.pause(); main.removeCallbacks(timer); super.onPause(); }
    @Override protected void onDestroy() { voice.destroy(); main.removeCallbacks(timer); network.shutdownNow(); super.onDestroy(); }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code==VoiceCalls.MICROPHONE_REQUEST) {
            voice.microphoneResult(results.length>0 && results[0]==android.content.pm.PackageManager.PERMISSION_GRANTED);
        }
    }

    private int dp(int value) { return Math.round(value*getResources().getDisplayMetrics().density); }

    private GradientDrawable rounded(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(14));
        return shape;
    }

    private TextView label(CharSequence name, int size, boolean bold, int color) {
        TextView view = new TextView(this);
        view.setText(name);
        view.setTextSize(size);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        return view;
    }

    private LinearLayout page() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(background);
        scroll.setOnApplyWindowInsetsListener((view,insets)->{
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                view.setPadding(bars.left,bars.top,bars.right,bars.bottom);
            }
            return insets;
        });
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20),dp(18),dp(20),dp(20));
        scroll.addView(root);
        setContentView(scroll);
        return root;
    }

    private void add(LinearLayout container, View view, int gap) {
        LinearLayout.LayoutParams spec = new LinearLayout.LayoutParams(-1,-2);
        spec.bottomMargin = dp(gap);
        container.addView(view,spec);
    }

    private Button button(int title, boolean primary, Runnable action) {
        Button button = new Button(this);
        button.setText(title);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setTextColor(primary ? Color.parseColor("#102C25") : text);
        button.setBackground(rounded(primary ? accent : surface));
        button.setOnClickListener(view->action.run());
        return button;
    }

    private void setup() {
        grid = null;
        LinearLayout root = page();
        add(root,label("RESTO",32,true,text),8);
        add(root,label(getString(R.string.connection_setup),19,true,text),18);
        add(root,button(R.string.scan_qr,true,()->startActivityForResult(
            new android.content.Intent(this,ScanActivity.class),230)),12);
        LinearLayout fallback = new LinearLayout(this);
        fallback.setOrientation(LinearLayout.VERTICAL);
        fallback.setVisibility(View.GONE);
        add(root,button(R.string.pairing_fallback,false,()->fallback.setVisibility(
            fallback.getVisibility()==View.VISIBLE ? View.GONE : View.VISIBLE)),12);
        add(root,fallback,0);
        EditText pairing = new EditText(this);
        pairing.setSingleLine();
        pairing.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        pairing.setHint(R.string.pairing_code);
        pairing.setTextColor(text);
        pairing.setHintTextColor(muted);
        add(fallback,pairing,10);
        add(fallback,label(getString(R.string.pairing_hint),14,false,muted),14);
        LinearLayout manual = new LinearLayout(this);
        manual.setOrientation(LinearLayout.VERTICAL);
        manual.setVisibility(View.GONE);
        add(fallback,button(R.string.pairing_manual,false,()->manual.setVisibility(
            manual.getVisibility()==View.VISIBLE ? View.GONE : View.VISIBLE)),10);
        add(fallback,manual,0);
        EditText address = new EditText(this);
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint(R.string.server_url);
        address.setTextColor(text);
        address.setHintTextColor(muted);
        add(manual,address,12);
        EditText credential = new EditText(this);
        credential.setSingleLine();
        credential.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        credential.setHint(R.string.device_token);
        credential.setTextColor(text);
        credential.setHintTextColor(muted);
        add(manual,credential,18);
        status = label("",14,false,muted);
        Button connect = button(R.string.connect,true,()->{
            String code=pairing.getText().toString().trim();
            if (code.isEmpty()) {
                authenticate(address.getText().toString().trim(),credential.getText().toString().trim(),null,false);
                return;
            }
            authenticateCode(code);
        });
        add(fallback,connect,12);
        add(root,status,0);
    }

    @Override protected void onActivityResult(int request,int result,android.content.Intent data) {
        super.onActivityResult(request,result,data);
        if (request==230 && result==RESULT_OK && data!=null && api==null) {
            authenticateCode(data.getStringExtra("pairing"));
        }
    }

    private void authenticateCode(String code) {
        try {
            boolean oneTime=code.startsWith("RESTO2.");
            if ((!oneTime && !code.startsWith("RESTO1.")) || code.length()>512) throw new IllegalArgumentException();
            byte[] bytes=android.util.Base64.decode(code.substring(7),android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP);
            JSONObject payload=new JSONObject(new String(bytes,java.nio.charset.StandardCharsets.UTF_8));
            authenticate(payload.getString("url"),payload.getString("token"),payload.getString("pin"),oneTime);
        } catch(Exception invalid) { status.setText(R.string.pairing_invalid); }
    }

    private void authenticate(String address, String credential, String pin, boolean oneTime) {
        if (busy) return;
        busy = true;
        status.setText("");
        network.execute(()->{
            Api candidate;
            try {
                String deviceToken=credential;
                candidate = new Api(address,deviceToken,pin);
                if (oneTime) {
                    deviceToken=candidate.post("/v1/pair",new JSONObject()).getString("token");
                    candidate=new Api(address,deviceToken,pin);
                }
                candidate.get("/v1/session");
                session.save(address,deviceToken,pin);
            } catch (Exception failure) {
                main.post(()->{ if (!isDestroyed()) { busy=false; status.setText(oneTime ? R.string.pairing_network_failed : R.string.setup_failed); } });
                return;
            }
            Api connected=candidate;
            main.post(()->{
                if (isDestroyed()) return;
                busy = false;
                api = connected;
                voice.bind(api);
                authorized = true;
                tables = new JSONArray();
                drafts = new JSONArray();
                canPay = false;
                dashboard();
                if (active) refresh();
            });
        });
    }

    private void dashboard() {
        LinearLayout root = page();
        add(root,label(getString(R.string.tables),30,true,text),4);
        status = label(getString(R.string.offline),14,false,muted);
        add(root,status,14);
        add(root,button(R.string.refresh,false,this::refresh),14);
        grid = new GridLayout(this);
        grid.setColumnCount(getResources().getConfiguration().screenWidthDp>=620?3:2);
        add(root,grid,14);
        add(root,button(R.string.disconnect,false,this::disconnect),0);
        renderTables();
    }

    private boolean pending(long visitId) {
        for (int i=0;i<drafts.length();i++) {
            JSONObject operation = drafts.optJSONObject(i);
            if (operation != null && operation.optLong("visitId")==visitId) return true;
        }
        return false;
    }

    private void renderTables() {
        grid.removeAllViews();
        if (tables.length()==0) {
            grid.addView(label(getString(R.string.no_tables),16,false,muted));
            return;
        }
        for (int i=0;i<tables.length();i++) {
            JSONObject table = tables.optJSONObject(i);
            if (table == null) continue;
            long visitId = table.optLong("visitId",0);
            boolean paid = table.optInt("paid")==1;
            boolean queued = pending(visitId);
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding(dp(12),dp(10),dp(12),dp(10));
            card.setBackground(rounded(surface));
            GridLayout.LayoutParams spec = new GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED),
                GridLayout.spec(GridLayout.UNDEFINED,1f));
            spec.width = 0;
            spec.setGravity(Gravity.FILL_HORIZONTAL);
            spec.setMargins(dp(4),dp(4),dp(4),dp(4));
            grid.addView(card,spec);
            add(card,label(table.optString("number"),24,true,text),3);
            add(card,label(table.optString("hall"),13,false,muted),6);
            String state = visitId==0 ? getString(R.string.free) :
                getString(R.string.occupied,table.optInt("guests"));
            add(card,label(state,14,true,text),4);
            if (visitId!=0) {
                int payment = paid ? R.string.paid : queued ? R.string.payment_pending : R.string.unpaid;
                add(card,label(getString(payment),13,false,muted),7);
            }
            if (authorized && canPay && visitId!=0 && !paid && !queued) {
                add(card,button(R.string.payment_action,true,()->enqueue(table.optLong("id"),visitId)),0);
            }
        }
    }

    private void enqueue(long tableId,long visitId) {
        if (busy || pending(visitId)) return;
        try {
            JSONObject operation = new JSONObject().put("tableId",tableId).put("visitId",visitId)
                .put("operationId",UUID.randomUUID().toString());
            JSONArray updated = new JSONArray(drafts.toString()).put(operation);
            if (!prefs.edit().putString("drafts",updated.toString()).commit()) throw new IllegalStateException();
            drafts = updated;
            renderTables();
            refresh();
        } catch (Exception failure) { status.setText(R.string.saving_failed); }
    }

    private void refresh() {
        main.removeCallbacks(timer);
        if (!active || busy || api == null || !authorized) return;
        busy = true;
        Api current = api;
        JSONArray pending = drafts;
        network.execute(()->sync(current,pending));
    }

    private void sync(Api current,JSONArray pending) {
        JSONObject result = null;
        int message = R.string.online;
        int completed = 0;
        boolean rejected = false;
        try {
            for (;completed<pending.length();completed++) {
                try { current.pay(pending.getJSONObject(completed)); }
                catch (Api.Rejected error) {
                    if (error.status==409 || error.status==403 || error.status==400) rejected = true;
                    else throw error;
                }
            }
            result = current.get("/v1/tables");
            if (rejected) message = R.string.payment_rejected;
        } catch (Exception failure) {
            message = failure instanceof Api.Rejected && ((Api.Rejected)failure).status==401 ?
                R.string.access_revoked : R.string.offline;
        }
        JSONArray remaining = new JSONArray();
        for (int i=completed;i<pending.length();i++) remaining.put(pending.optJSONObject(i));
        JSONObject fetched = result;
        int notice = message;
        main.post(()->{
            if (isDestroyed() || api!=current) return;
            busy = false;
            if (notice==R.string.access_revoked) authorized = false;
            JSONArray updated = fetched==null ? null : fetched.optJSONArray("tables");
            JSONArray queue = updated==null ? drafts : remaining;
            SharedPreferences.Editor edit = prefs.edit().putString("drafts",queue.toString());
            if (updated!=null) edit.putString("tables",updated.toString())
                .putBoolean("canPay",fetched.optBoolean("canPay"));
            if (edit.commit()) {
                drafts = queue;
                if (updated!=null) { tables=updated; canPay=fetched.optBoolean("canPay"); }
                status.setText(notice);
            } else status.setText(R.string.saving_failed);
            renderTables();
            if (active && authorized) main.postDelayed(timer,10_000);
        });
    }

    private void disconnect() {
        if (busy) return;
        new AlertDialog.Builder(this).setTitle(R.string.disconnect_title).setMessage(R.string.disconnect_note)
            .setNegativeButton(android.R.string.cancel,null)
            .setPositiveButton(R.string.disconnect,(dialog,which)->{
                if (busy) return;
                if (!session.clear()) { status.setText(R.string.saving_failed); return; }
                main.removeCallbacks(timer);
                api=null;
                voice.bind(null);
                tables=new JSONArray();
                drafts=new JSONArray();
                setup();
            }).show();
    }
}
