package studio.framecue.android;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ImageSpan;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Common layout and controls for recording and reviewing a clip. */
final class PhoneUi {
    static final int PAPER = 0xfff5f8ff, MUTED = 0xffaab6cb, ACCENT = 0xff8cb4ff;
    static final int INK = 0xff0c0f15, PANEL = 0xff151922, LINE = 0xff2b3140;
    static final int FIELD = 0xff1d222d, BLUE = 0xff3669ed, RECORD = 0xffc92646;
    static final int MATCH = LinearLayout.LayoutParams.MATCH_PARENT;
    static final int AUTO = LinearLayout.LayoutParams.WRAP_CONTENT;
    final Activity activity;
    final ScrollView scroll;
    final LinearLayout body;

    PhoneUi(Activity activity) {
        this.activity = activity;
        scroll = new ScrollView(activity);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(INK);
        body = column();
        scroll.addView(body, MATCH, AUTO);
        // Keep the text column centered in landscape and on tablets.
        scroll.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            int side = Math.max(dp(22), (r - l - v.getPaddingLeft() - v.getPaddingRight() - dp(520)) / 2);
            body.setPadding(side, dp(22), side, dp(28));
        });
        if (Build.VERSION.SDK_INT >= 30) {
            activity.getWindow().setDecorFitsSystemWindows(false);
            scroll.setOnApplyWindowInsetsListener((v, w) -> {
                var insets = w.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                    | WindowInsets.Type.ime());
                v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                return w;
            });
        }
        activity.setContentView(scroll);
    }

    int dp(int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    GradientDrawable shape(int color, int radius, int stroke) {
        GradientDrawable result = new GradientDrawable();
        result.setColor(color);
        result.setCornerRadius(dp(radius));
        if (stroke != 0) result.setStroke(dp(1), stroke);
        return result;
    }

    LinearLayout column() {
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    LinearLayout row() {
        LinearLayout layout = new LinearLayout(activity);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    LinearLayout panel() {
        LinearLayout box = column();
        box.setBackground(shape(PANEL, 14, LINE));
        box.setPadding(dp(16), dp(16), dp(16), dp(16));
        return box;
    }

    void add(LinearLayout parent, View view, int gap) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(MATCH, AUTO);
        size.topMargin = dp(gap);
        parent.addView(view, size);
    }

    void add(View view, int gap) {
        add(body, view, gap);
    }

    TextView text(String value, int size, int color, boolean medium) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        view.setTypeface(Typeface.create(medium ? "sans-serif-medium" : "sans-serif", Typeface.NORMAL));
        if (size >= 20) view.setLetterSpacing(-0.028f);
        view.setLineSpacing(0, 1.12f);
        return view;
    }

    TextView detail(String value) {
        return text(value, 14, MUTED, false);
    }

    TextView label(String value) {
        TextView view = text(value, 12, MUTED, true);
        view.setLetterSpacing(0.09f);
        return view;
    }

    void landscape() {
        ImageView view = new ImageView(activity);
        view.setImageResource(R.drawable.horizon);
        view.setAdjustViewBounds(true);
        view.setMaxHeight(dp(156));
        view.setScaleType(ImageView.ScaleType.CENTER_CROP);
        view.setBackground(shape(PANEL, 14, 0));
        view.setClipToOutline(true);
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        add(view, 22);
    }

    void icon(TextView text, int resource) {
        text.setCompoundDrawablesRelativeWithIntrinsicBounds(resource, 0, 0, 0);
        text.setCompoundDrawablePadding(dp(10));
        text.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
    }

    Button action(String title, boolean accent, Runnable click) {
        return action(title, accent ? BLUE : FIELD, 0, click);
    }

    Button action(String title, int color, int icon, Runnable click) {
        Button button = new Button(activity);
        if (icon == 0) button.setText(title);
        else {
            SpannableString label = new SpannableString("\ufffc  " + title);
            label.setSpan(new ImageSpan(activity, icon, ImageSpan.ALIGN_CENTER), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            button.setText(label);
            button.setContentDescription(title);
        }
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setLetterSpacing(0);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextColor(0xffffffff);
        button.setMinimumHeight(dp(56));
        button.setPadding(dp(14), dp(14), dp(14), dp(14));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33ffffff),
            shape(color, 12, color == FIELD ? 0xff354052 : color == BLUE ? 0xff5280f5 : 0xffed4964), null));
        button.setStateListAnimator(null);
        button.setOnClickListener(v -> click.run());
        return button;
    }

    void header() {
        body.removeAllViews();
        LinearLayout top = row();
        ImageView logo = new ImageView(activity);
        logo.setImageResource(R.drawable.ic_framecue);
        top.addView(logo, dp(33), dp(33));
        TextView name = text("Framecue", 21, PAPER, true);
        name.setPadding(dp(11), 0, 0, 0);
        top.addView(name, new LinearLayout.LayoutParams(0, AUTO, 1));
        add(top, 0);
        scroll.scrollTo(0, 0);
    }
}
