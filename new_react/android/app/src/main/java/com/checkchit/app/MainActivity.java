package com.checkchit.app;

import com.getcapacitor.BridgeActivity;
import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.view.WindowManager;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CheckchitSecurityPlugin.class);
        super.onCreate(savedInstanceState);
        // Local debug builds allow screenshots for UI testing. Release account
        // screens remain protected from screenshots and recent-apps previews.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
