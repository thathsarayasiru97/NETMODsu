package com.netmodsu.qs;

import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;

public class NetModTileService extends TileService {

    @Override
    public void onStartListening() {
        super.onStartListening();
        updateTileState();
    }

    @Override
    public void onClick() {
        super.onClick();
        try {
            Runtime.getRuntime().exec(new String[]{"sh", "/data/adb/modules/netmodsu/action.sh"});
        } catch (Exception e) {
            e.printStackTrace();
        }
        try {
            Thread.sleep(350);
        } catch (InterruptedException ignored) {}
        updateTileState();
    }

    private void updateTileState() {
        Tile tile = getQsTile();
        if (tile == null) return;

        boolean enabled = true;
        try {
            File stateFile = new File("/data/adb/netmodsu/state");
            if (stateFile.exists()) {
                BufferedReader br = new BufferedReader(new FileReader(stateFile));
                String line = br.readLine();
                br.close();
                enabled = "1".equals(line != null ? line.trim() : "1");
            }
        } catch (Exception ignored) {}

        tile.setState(enabled ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        tile.setLabel("NETMODsu");
        tile.updateTile();
    }
}
