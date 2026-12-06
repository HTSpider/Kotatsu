package app.kotatsu.phone;

import android.content.Context;

import com.google.android.gms.cast.CastMediaControlIntent;
import com.google.android.gms.cast.framework.CastOptions.Builder;
import com.google.android.gms.cast.framework.OptionsProvider;
import com.google.android.gms.cast.framework.SessionProvider;

import java.util.List;

/** Casting uses Google's standard player on the TV, so there's nothing to register or set up. */
public class CastOptions implements OptionsProvider {
    @Override
    public com.google.android.gms.cast.framework.CastOptions getCastOptions(Context context) {
        return new Builder().setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID).build();
    }

    @Override
    public List<SessionProvider> getAdditionalSessionProviders(Context context) {
        return null;
    }
}
