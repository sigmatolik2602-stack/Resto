package uz.resto.staff;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.InputStream;
import java.util.Collections;

@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private Camera camera;
    private SurfaceHolder surface;
    private boolean resumed;
    private boolean finished;
    private long nextFrame;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        TextView hint=new TextView(this);
        hint.setText("Наведите камеру на QR-код в RESTO Desktop");
        hint.setTextSize(18);
        int padding=Math.round(16*getResources().getDisplayMetrics().density);
        hint.setPadding(padding,padding,padding,padding);
        root.addView(hint);
        SurfaceView view=new SurfaceView(this);
        view.getHolder().addCallback(this);
        root.addView(view,new LinearLayout.LayoutParams(-1,0,1));
        Button file=new Button(this);
        file.setText("Открыть изображение QR");
        file.setOnClickListener(v->startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"),2));
        root.addView(file);
        setContentView(root);
        if (checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA},1);
        }
    }

    @Override protected void onResume() { super.onResume(); resumed=true; startCamera(); }
    @Override protected void onPause() { resumed=false; stopCamera(); super.onPause(); }
    @Override public void surfaceCreated(SurfaceHolder holder) { surface=holder; startCamera(); }
    @Override public void surfaceChanged(SurfaceHolder holder,int format,int w,int h) {}
    @Override public void surfaceDestroyed(SurfaceHolder holder) { surface=null; stopCamera(); }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code==1) startCamera();
    }

    private void startCamera() {
        if (camera!=null || surface==null || !resumed || finished ||
            checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) return;
        try {
            camera=Camera.open();
            Camera.Parameters params=camera.getParameters();
            params.setPreviewFormat(ImageFormat.NV21);
            if (params.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            camera.setParameters(params);
            Camera.Size size=camera.getParameters().getPreviewSize();
            camera.setDisplayOrientation(90);
            camera.setPreviewDisplay(surface);
            camera.setPreviewCallback((bytes,c)->{
                long time=SystemClock.elapsedRealtime();
                if (finished || time<nextFrame) return;
                nextFrame=time+220;
                decode(new PlanarYUVLuminanceSource(bytes,size.width,size.height,0,0,size.width,size.height,false));
            });
            camera.startPreview();
        } catch (Exception error) {
            stopCamera();
            Toast.makeText(this,"Камера недоступна. Можно открыть изображение QR.",Toast.LENGTH_LONG).show();
        }
    }

    private void stopCamera() {
        if (camera==null) return;
        camera.setPreviewCallback(null);
        camera.release();
        camera=null;
    }

    private boolean decode(LuminanceSource image) {
        try {
            String code=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image)),
                Collections.singletonMap(DecodeHintType.TRY_HARDER,Boolean.TRUE)).getText();
            if ((!code.startsWith("RESTO2.") && !code.startsWith("RESTO1.")) || code.length()>512) return false;
            finished=true;
            setResult(RESULT_OK,new Intent().putExtra("pairing",code));
            finish();
            return true;
        } catch (ReaderException error) { return false; }
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request!=2 || result!=RESULT_OK || data==null || data.getData()==null) return;
        try {
            BitmapFactory.Options options=new BitmapFactory.Options();
            options.inJustDecodeBounds=true;
            try (InputStream in=getContentResolver().openInputStream(data.getData())) {
                BitmapFactory.decodeStream(in,null,options);
            }
            while (Math.max(options.outWidth,options.outHeight)/Math.max(options.inSampleSize,1)>1600) {
                options.inSampleSize=Math.max(options.inSampleSize,1)*2;
            }
            options.inJustDecodeBounds=false;
            try (InputStream in=getContentResolver().openInputStream(data.getData())) {
                Bitmap bitmap=BitmapFactory.decodeStream(in,null,options);
                if (bitmap!=null) {
                    int w=bitmap.getWidth(), h=bitmap.getHeight();
                    int[] pixels=new int[w*h];
                    bitmap.getPixels(pixels,0,w,0,0,w,h);
                    bitmap.recycle();
                    if (decode(new RGBLuminanceSource(w,h,pixels))) return;
                }
            }
        } catch (Exception error) { /* The image could not be read. */ }
        Toast.makeText(this,"QR-код RESTO не найден на изображении.",Toast.LENGTH_LONG).show();
    }
}
