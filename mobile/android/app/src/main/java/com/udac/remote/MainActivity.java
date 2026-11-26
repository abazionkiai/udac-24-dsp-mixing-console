package com.udac.remote;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

/**
 * UDAC REMOTE — phone control surface shell.
 *
 * The screen stays awake while the surface is live (a mixing remote must
 * not blank mid-show); the WebView itself is the standard Capacitor bridge
 * serving the offline launcher, then the live remote surface of the PC.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // the operator reads meters and grabs faders mid-mix — no screen sleep
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
