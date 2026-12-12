using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace MeetingWorkspace.Native
{
    internal sealed partial class Capsule
    {
        private static readonly Brush Ink = ColorBrush("#14171f"), Quiet = ColorBrush("#5d6779"), Secondary = ColorBrush("#4b5563"),
            Line = ColorBrush("#e2e7f0"), Faint = ColorBrush("#e8ecf2"), Wash = ColorBrush("#f4f6fa"),
            White = Brushes.White, WhiteTint = ColorBrush("#FAFFFFFF"), Accent = ColorBrush("#4d6bfe"),
            Red = ColorBrush("#e11d48"), RedTint = ColorBrush("#fff1f2"), RedLine = ColorBrush("#fecdd3"),
            Amber = ColorBrush("#b45309"), AmberTint = ColorBrush("#fffbeb"), AmberLine = ColorBrush("#fde68a");
        private static SolidColorBrush ColorBrush(string hex)
        { var b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex)); b.Freeze(); return b; }
        private static readonly FontFamily Mono = new FontFamily("Consolas");
        private Border orb, capPanel, padPanel, warningPanel, promptPanel, orbNote, diskBadge, editorBorder;
        private TextBlock orbClock, capClock, padClock, capStatus, warningText, diskText, promptText, editorHint, editorPlaceholder;
        private FrameworkElement orbFigure;
        private Ellipse capDot, padDot;
        private StackPanel root, capMeters, padMeters, notesList, orbFace;
        private Rectangle[] capMic, capSys, padMic, padSys;
        private Button capStart, capPause, capStop, capNote, capOpen, padPause, padStop, send, primary, cancel, returnSave;
        private TextBox editor;
        private ScrollViewer notesScroll;
        private string orbVisual;
        private bool editorWasActive;
        private static TextBlock Label(string text, double size, Brush brush)
        { return new TextBlock { Text = text, FontSize = size, Foreground = brush, VerticalAlignment = VerticalAlignment.Center }; }
        private static TextBlock ClockLabel(double size)
        { return new TextBlock { FontFamily = Mono, FontSize = size, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center }; }
        private static Border Box(double radius, Brush bg, Brush stroke, Thickness padding)
        { return new Border { CornerRadius = new CornerRadius(radius), Background = bg, BorderBrush = stroke, BorderThickness = new Thickness(1), Padding = padding }; }
        private static void SetAccessibleName(DependencyObject control, string name) { AutomationProperties.SetName(control, name); }
        private static DropShadowEffect Shadow(double radius, double depth, double opacity)
        { return new DropShadowEffect { BlurRadius = radius, ShadowDepth = depth, Direction = 270, Color = Color.FromRgb(15, 23, 42), Opacity = opacity }; }
        private static StackPanel Row() { return new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center }; }
        private static void Visible(UIElement element, bool yes) { element.Visibility = yes ? Visibility.Visible : Visibility.Collapsed; }

        // Exact 24×24 React Icon path strings for the used path icons (client.js Icon);
        // play, pause, stop and mic use the same polygon / rounded-rect primitives.
        private static FrameworkElement VectorIcon(string name, Brush brush, double size)
        {
            var canvas = new Canvas { Width = 24, Height = 24, IsHitTestVisible = false };
            switch (name)
            {
                case "mic":
                    AddRect(canvas, 9, 2.5, 6, 12.5, 3, null, brush);
                    AddPath(canvas, "M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6", brush, null); break;
                case "play": AddPath(canvas, "M7 5 19 12 7 19 7 5Z", null, brush); break;
                case "pause":
                    AddRect(canvas, 6, 5, 4, 14, 1, brush, null); AddRect(canvas, 14, 5, 4, 14, 1, brush, null); break;
                case "stop": AddRect(canvas, 6, 6, 12, 12, 2, brush, null); break;
                case "note":
                    AddPath(canvas, "M12 20h9", brush, null);
                    AddPath(canvas, "M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z", brush, null); break;
                case "open": AddPath(canvas, "M14 3h7v7M10 14 21 3M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5", brush, null); break;
                case "collapse": AddPath(canvas, "M5 12h14", brush, null); break;
                case "close": AddPath(canvas, "M18 6 6 18M6 6l12 12", brush, null); break;
                case "send": AddPath(canvas, "M12 19V5m-6 6 6-6 6 6", brush, null); break;
            }
            return new Viewbox { Width = size, Height = size, Child = canvas, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
        }
        private static void AddPath(Canvas canvas, string data, Brush stroke, Brush fill)
        { canvas.Children.Add(new Path { Data = Geometry.Parse(data), Stroke = stroke, Fill = fill, StrokeThickness = 1.75, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round }); }
        private static void AddRect(Canvas canvas, double x, double y, double width, double height, double radius, Brush fill, Brush stroke)
        {
            var rect = new Rectangle { Width = width, Height = height, RadiusX = radius, RadiusY = radius, StrokeThickness = 1.75, Fill = fill, Stroke = stroke };
            Canvas.SetLeft(rect, x); Canvas.SetTop(rect, y); canvas.Children.Add(rect);
        }

        private static void ButtonContent(Button button, string accessibility, string label, string icon)
        {
            SetAccessibleName(button, accessibility);
            button.ToolTip = accessibility;
            var r = Row();
            if (icon != null) r.Children.Add(VectorIcon(icon, button.Foreground, 13));
            if (label != null)
            {
                var l = Label(label, 12, button.Foreground);
                if (icon != null) l.Margin = new Thickness(4, 0, 0, 0);
                r.Children.Add(l);
            }
            button.Content = r;
        }
        private Button Control(string accessibility, string label, string icon, Action hit, Brush bg, Brush stroke, Brush text, int radius, bool compact = false, bool keepFocus = false)
        {
            var b = new Button { Focusable = false, IsTabStop = false, Cursor = Cursors.Hand, Height = compact ? 26 : 28, MinWidth = compact ? 26 : 0,
                Padding = new Thickness(compact ? 0 : 9, 0, compact ? 0 : 9, 0), Background = bg, BorderBrush = stroke, BorderThickness = new Thickness(1),
                Foreground = text, FontWeight = FontWeights.Medium,
                HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
            var factory = new FrameworkElementFactory(typeof(Border));
            factory.Name = "chrome";
            factory.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
            factory.SetBinding(Border.BackgroundProperty, TemplateBinding(BackgroundProperty));
            factory.SetBinding(Border.BorderBrushProperty, TemplateBinding(BorderBrushProperty));
            factory.SetBinding(Border.BorderThicknessProperty, TemplateBinding(BorderThicknessProperty));
            factory.SetBinding(Border.PaddingProperty, TemplateBinding(PaddingProperty));
            var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            factory.AppendChild(presenter);
            var template = new ControlTemplate(typeof(Button)) { VisualTree = factory };
            var hoverRed = new MultiTrigger();
            hoverRed.Conditions.Add(new Condition(IsMouseOverProperty, true));
            hoverRed.Conditions.Add(new Condition(BackgroundProperty, Red));
            hoverRed.Setters.Add(new Setter(Border.BackgroundProperty, ColorBrush("#be123c"), "chrome"));
            var hoverInk = new MultiTrigger();
            hoverInk.Conditions.Add(new Condition(IsMouseOverProperty, true));
            hoverInk.Conditions.Add(new Condition(BackgroundProperty, Ink));
            hoverInk.Setters.Add(new Setter(Border.BackgroundProperty, ColorBrush("#272c38"), "chrome"));
            var hoverRedTint = new MultiTrigger();
            hoverRedTint.Conditions.Add(new Condition(IsMouseOverProperty, true));
            hoverRedTint.Conditions.Add(new Condition(BackgroundProperty, RedTint));
            hoverRedTint.Setters.Add(new Setter(Border.BackgroundProperty, ColorBrush("#ffe4e6"), "chrome"));
            var hoverAccent = new MultiTrigger();
            hoverAccent.Conditions.Add(new Condition(IsMouseOverProperty, true));
            hoverAccent.Conditions.Add(new Condition(BackgroundProperty, Accent));
            hoverAccent.Setters.Add(new Setter(Border.BackgroundProperty, ColorBrush("#3b58ee"), "chrome"));
            var hoverDefault = new Trigger { Property = IsMouseOverProperty, Value = true };
            hoverDefault.Setters.Add(new Setter(Border.BackgroundProperty, Wash, "chrome"));
            template.Triggers.Add(hoverDefault);
            template.Triggers.Add(hoverRedTint);
            template.Triggers.Add(hoverAccent);
            template.Triggers.Add(hoverInk);
            template.Triggers.Add(hoverRed);
            var disabled = new Trigger { Property = IsEnabledProperty, Value = false };
            disabled.Setters.Add(new Setter(OpacityProperty, .52)); template.Triggers.Add(disabled);
            b.Template = template;
            ButtonContent(b, accessibility, label, icon);
            b.Click += delegate { if (!keepFocus) LeaveEditor(true); hit(); };
            return b;
        }
        private static System.Windows.Data.Binding TemplateBinding(DependencyProperty property)
        { return new System.Windows.Data.Binding(property.Name) { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent) }; }
        private static void Add(Panel row, FrameworkElement element, double left = 5)
        { element.Margin = new Thickness(left, 0, 0, 0); row.Children.Add(element); }

        private void BuildContent()
        {
            FontFamily = new FontFamily("Segoe UI, Microsoft YaHei UI");
            FontSize = 12;
            Foreground = Ink;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);
            root = new StackPanel { Margin = new Thickness(12), Background = Brushes.Transparent };
            Content = root;
            BuildPrompt();
            BuildOrb();
            BuildCapsule();
            BuildPad();
            warningText = Label("", 12, Amber); warningText.TextWrapping = TextWrapping.Wrap;
            warningPanel = Box(10, AmberTint, AmberLine, new Thickness(11, 6, 11, 6));
            warningPanel.Child = warningText; warningPanel.MaxWidth = 360; warningPanel.Margin = new Thickness(0, 5, 0, 0);
            root.Children.Add(warningPanel);
        }

        private void BuildPrompt()
        {
            var p = new StackPanel();
            promptText = Label("", 12, Ink); promptText.TextWrapping = TextWrapping.Wrap; p.Children.Add(promptText);
            var controls = new WrapPanel { HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0) };
            cancel = Control("取消", "取消", null, CancelPrompt, White, Faint, Ink, 8);
            returnSave = Control("保存草稿", "保存草稿", "send", delegate { CancelPrompt(); Action("note"); }, Accent, Accent, White, 8);
            primary = Control("结束录音", "结束录音", null, ConfirmPrompt, Red, Red, White, 8);
            controls.Children.Add(cancel); Add(controls, returnSave, 6); Add(controls, primary, 6); p.Children.Add(controls);
            promptPanel = Box(14, WhiteTint, Line, new Thickness(12, 9, 12, 9));
            promptPanel.Child = p; promptPanel.Width = 316; promptPanel.HorizontalAlignment = HorizontalAlignment.Right;
            promptPanel.Margin = new Thickness(0, 0, 0, 6); promptPanel.Effect = Shadow(12, 3, .16);
            root.Children.Add(promptPanel);
        }

        private void BuildOrb()
        {
            orb = Box(24, WhiteTint, Line, new Thickness(0)); orb.Width = orb.Height = 48;
            orb.HorizontalAlignment = HorizontalAlignment.Right; orb.Effect = Shadow(14, 4, .17); orb.Cursor = Cursors.Hand;
            var g = new Grid(); orb.Child = g;
            orbFace = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            orbClock = ClockLabel(9); orbClock.HorizontalAlignment = HorizontalAlignment.Center;
            orbFace.Children.Add(orbClock); g.Children.Add(orbFace);
            orbNote = Box(4, Accent, White, new Thickness(0)); orbNote.Width = orbNote.Height = 8; orbNote.Margin = new Thickness(0, 2, 2, 0);
            orbNote.HorizontalAlignment = HorizontalAlignment.Right; orbNote.VerticalAlignment = VerticalAlignment.Top; g.Children.Add(orbNote);
            root.Children.Add(orb);
            DragFrom(orb, delegate { SetMode(Mode.Capsule); });
        }

        private void BuildCapsule()
        {
            // A horizontal stack measures to the sum of its children; a WrapPanel can report a
            // narrower DesiredSize while still arranging children past the window edge.
            var row = Row();
            var signal = Row(); capDot = new Ellipse { Width = 8, Height = 8 }; signal.Children.Add(capDot);
            capStatus = Label("待命", 12.5, Quiet); Add(signal, capStatus);
            capClock = ClockLabel(12); Add(signal, capClock);
            capMeters = Row(); capMic = Meter(capMeters, "麦"); capSys = Meter(capMeters, "扬");
            diskText = Label("", 10.5, Quiet);
            diskBadge = Box(5, Wash, Faint, new Thickness(4, 0, 4, 0)); diskBadge.Child = diskText; Add(capMeters, diskBadge);
            Add(signal, capMeters); Add(signal, new Border { Width = 1, Height = 16, Background = Faint }, 7);
            signal.MinHeight = 28;
            signal.Cursor = Cursors.Hand;
            DragFrom(signal, null);
            row.Children.Add(signal);
            capStart = Control("开始录音", "开始录音", "mic", delegate { OpenPrompt(Prompt.Start); }, Ink, Ink, White, 8);
            capPause = Control("暂停录音", "暂停", "pause", TogglePause, White, Faint, Ink, 8);
            capStop = Control("结束录音", "结束录音", "stop", delegate { OpenPrompt(Prompt.Stop); }, RedTint, RedLine, Red, 8);
            capNote = Control("记手记", "记手记", "note", delegate { SetMode(Mode.Pad); }, White, Faint, Ink, 8);
            capOpen = Control("打开会议", "打开会议", "open", delegate { Action("open_meeting"); }, Brushes.Transparent, Brushes.Transparent, Secondary, 8);
            Visible(capOpen, false); // stock Desktop exposes no safe window-activation bridge yet
            var collapse = Control("收起为微球", null, "collapse", delegate { SetMode(Mode.Orb); }, Brushes.Transparent, Brushes.Transparent, Secondary, 8, true);
            var back = Control("收回应用内", "收回", null, RequestClose, White, Faint, Secondary, 8);
            foreach (var b in new[] { capStart, capPause, capStop, capNote, capOpen, collapse, back }) Add(row, b);
            var rowScroll = new ScrollViewer { Content = row, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, VerticalScrollBarVisibility = ScrollBarVisibility.Disabled, Focusable = false };
            capPanel = Box(16, WhiteTint, Line, new Thickness(12, 8, 8, 8)); capPanel.Child = rowScroll; capPanel.Effect = Shadow(14, 4, .18);
            SetAccessibleName(capPanel, "录音操作"); root.Children.Add(capPanel);
        }

        private Rectangle[] Meter(Panel parent, string title)
        {
            var group = Row(); SetAccessibleName(group, title + "音量"); group.ToolTip = title + "音量";
            group.Children.Add(Label(title, 10.5, Quiet));
            var bars = new Rectangle[5];
            for (int i = 0; i < bars.Length; i++)
            {
                bars[i] = new Rectangle { Width = 2.5, Height = 5, RadiusX = 1.25, RadiusY = 1.25, VerticalAlignment = VerticalAlignment.Center, Fill = Quiet };
                Add(group, bars[i], 2);
            }
            Add(parent, group, 6);
            return bars;
        }

        private void BuildPad()
        {
            var panel = new DockPanel { LastChildFill = true };
            var header = new DockPanel { LastChildFill = true };
            var controls = Row();
            padPause = Control("暂停录音", null, "pause", TogglePause, Brushes.Transparent, Brushes.Transparent, Secondary, 7, true);
            padStop = Control("结束录音", null, "stop", delegate { OpenPrompt(Prompt.Stop); }, RedTint, RedLine, Red, 7, true, true);
            var padCollapse = Control("收回到悬浮控制条", null, "collapse", delegate { SetMode(Mode.Capsule); }, Brushes.Transparent, Brushes.Transparent, Secondary, 7, true);
            var padReturn = Control("收回应用内", null, "close", RequestClose, Brushes.Transparent, Brushes.Transparent, Secondary, 7, true, true);
            foreach (var b in new[] { padPause, padStop, padCollapse, padReturn }) Add(controls, b, 4);
            DockPanel.SetDock(controls, Dock.Right); header.Children.Add(controls);
            var title = Row(); title.Cursor = Cursors.Hand;
            padDot = new Ellipse { Width = 8, Height = 8 }; title.Children.Add(padDot);
            Add(title, Label("速记", 12.5, Ink)); padClock = ClockLabel(12); Add(title, padClock);
            padMeters = Row(); padMic = Meter(padMeters, "麦"); padSys = Meter(padMeters, "扬"); Add(title, padMeters);
            header.Children.Add(title); DragFrom(title, null);
            var head = new Border { Child = header, CornerRadius = new CornerRadius(15, 15, 0, 0), BorderBrush = Faint,
                BorderThickness = new Thickness(0, 0, 0, 1), Padding = new Thickness(11, 6, 8, 6), Background = ColorBrush("#fafbfd") };
            DockPanel.SetDock(head, Dock.Top); panel.Children.Add(head);

            var footer = new StackPanel(); var inputRow = new DockPanel { LastChildFill = true };
            send = Control("保存手记", null, "send", delegate { Action("note"); }, Accent, Accent, White, 7, true);
            send.Margin = new Thickness(6, 0, 0, 0); send.VerticalAlignment = VerticalAlignment.Bottom;
            DockPanel.SetDock(send, Dock.Right); inputRow.Children.Add(send);
            editor = new TextBox { AcceptsReturn = true, AcceptsTab = false, MinHeight = 24, MaxHeight = 84, MaxLength = NoteLimit, BorderThickness = new Thickness(0),
                Padding = new Thickness(1, 3, 1, 3), Background = Brushes.Transparent, Foreground = Ink, TextWrapping = TextWrapping.Wrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, IsUndoEnabled = false };
            InputMethod.SetIsInputMethodEnabled(editor, true); SetAccessibleName(editor, "速记草稿");
            editor.PreviewMouseLeftButtonDown += delegate { EnterEditor(); };
            editor.LostKeyboardFocus += delegate
            {
                if (!editorActive) return;
                if (Keyboard.FocusedElement is ContextMenu) return;
                var cm = ContextMenuService.GetContextMenu(editor);
                if (cm != null && cm.IsOpen) return;
                LeaveEditor(true);
            };
            editor.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Key != Key.Enter || imeNative || imeRouted || clock.ElapsedMilliseconds < imeSettlesAt || Keyboard.Modifiers != ModifierKeys.None) return;
                // Preserve Shift+Enter for the native multiline editor; IME-processed keys are not Key.Enter.
                e.Handled = true;
                if (!send.IsEnabled) return;
                LeaveEditor(true); Action("note");
            };
            editor.AddHandler(TextCompositionManager.PreviewTextInputStartEvent, new TextCompositionEventHandler(delegate { imeRouted = true; }), true);
            editor.AddHandler(TextCompositionManager.PreviewTextInputUpdateEvent, new TextCompositionEventHandler(delegate { imeRouted = true; }), true);
            editor.AddHandler(TextCompositionManager.TextInputEvent, new TextCompositionEventHandler(delegate
            { imeRouted = false; }), true);
            editor.TextChanged += delegate
            {
                if (editor.Text.Length > 0 && (draftMeeting == null || (draftMeeting != meetingId && pending == null))) draftMeeting = meetingId;
                else if (editor.Text.Length == 0 && pending == null) draftMeeting = null;
                UpdateEditor();
            };
            var editorHost = new Grid();
            editorPlaceholder = Label("随手记一点什么… (Enter)", 12, ColorBrush("#8b94a5"));
            editorPlaceholder.Margin = new Thickness(3, 3, 1, 3);
            editorPlaceholder.IsHitTestVisible = false;
            editorHost.Children.Add(editorPlaceholder);
            editorHost.Children.Add(editor);
            inputRow.Children.Add(editorHost);
            editorBorder = Box(10, White, Faint, new Thickness(7, 4, 7, 4)); editorBorder.Child = inputRow;
            editorBorder.MouseLeftButtonDown += delegate { EnterEditor(); };
            footer.Children.Add(editorBorder);
            editorHint = Label("Enter 保存 · Shift+Enter 换行", 11, Quiet); editorHint.Margin = new Thickness(0, 5, 0, 0); editorHint.HorizontalAlignment = HorizontalAlignment.Right;
            footer.Children.Add(editorHint);
            var foot = new Border { Child = footer, CornerRadius = new CornerRadius(0, 0, 15, 15), BorderBrush = Faint,
                BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(10, 7, 10, 7), Background = ColorBrush("#fafbfd") };
            DockPanel.SetDock(foot, Dock.Bottom); panel.Children.Add(foot);
            notesList = new StackPanel { Margin = new Thickness(11, 5, 11, 5) };
            notesScroll = new ScrollViewer { Content = notesList, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false,
                MinHeight = 48, MaxHeight = 216 };
            SetAccessibleName(notesScroll, "本场手记"); panel.Children.Add(notesScroll);
            padPanel = Box(16, WhiteTint, Line, new Thickness(0)); padPanel.Width = 360;
            padPanel.Child = panel; padPanel.Effect = Shadow(16, 5, .20); SetAccessibleName(padPanel, "会中速记"); root.Children.Add(padPanel);
            UpdateNotes(null);
        }

        private void TogglePause() { Action(status == "paused" ? "resume" : "pause"); }
        private void SetMode(Mode next)
        {
            if (mode == next) return;
            LeaveEditor(true);
            mode = next; prompt = Prompt.None;
            UpdateSurface();
        }
        private void UpdateSurface()
        {
            bool connected = sessionId != null, waiting = pending != null, active = meetingId != null;
            bool fault = IsFault, recording = status == "recording", paused = status == "paused";
            bool activeTransition = status == "pausing" || status == "resuming";
            string msg = String.IsNullOrEmpty(lastError) ? warning : String.IsNullOrEmpty(warning) ? lastError : lastError + "\n" + warning;
            Brush tone = fault || recording || status == "pausing" ? Red : paused || status == "resuming" ? Amber : Quiet;
            Visible(orb, mode == Mode.Orb); Visible(capPanel, mode == Mode.Capsule); Visible(padPanel, mode == Mode.Pad);
            Visible(warningPanel, mode != Mode.Orb && msg.Length != 0);
            warningPanel.Background = fault || lastError.Length != 0 ? RedTint : AmberTint;
            warningPanel.BorderBrush = fault || lastError.Length != 0 ? RedLine : AmberLine;
            warningText.Foreground = fault || lastError.Length != 0 ? Red : Amber; warningText.Text = msg;
            Visible(promptPanel, prompt != Prompt.None);
            if (prompt != Prompt.None)
            {
                string cancelText = prompt == Prompt.Stop ? "继续录音" : prompt == Prompt.Return ? "继续编辑" : "取消";
                string primaryText = prompt == Prompt.Stop ? "结束录音" : prompt == Prompt.Return ? "放弃草稿并收回" : "确定开始录音";
                if ((string)cancel.ToolTip != cancelText) ButtonContent(cancel, cancelText, cancelText, null);
                if ((string)primary.ToolTip != primaryText) ButtonContent(primary, primaryText, primaryText, null);
                primary.Background = primary.BorderBrush = prompt == Prompt.Start ? Ink : Red;
                promptText.Text = prompt == Prompt.Stop ? "结束录音并开始处理此次会议？" : prompt == Prompt.Return ?
                    (waiting ? "手记正在保存。你可以等待回执，再收回小窗。" : "还有未保存的手记，是否放弃草稿并收回小窗？") :
                    "将录制麦克风和系统声音（可能包含所有可听到的应用）。请先取得与会者同意，并关闭不希望录入的声音。";
                Visible(primary, prompt != Prompt.Return || !waiting);
                Visible(returnSave, prompt == Prompt.Return && CanNote && !waiting && !String.IsNullOrWhiteSpace(editor.Text));
            }
            capDot.Fill = padDot.Fill = tone;
            capClock.Foreground = padClock.Foreground = orbClock.Foreground = tone;
            capStatus.Foreground = tone;
            capStatus.Text = !connected ? "正在连接" : status == "starting" ? "正在开录" : status == "pausing" ? "正在暂停…" : status == "resuming" ? "正在恢复…" : status == "stopping" ? "正在结束" : fault ? "录音异常" : "待命";
            Visible(capStatus, !recording && !paused); Visible(capClock, recording || paused || activeTransition || fault);
            Visible(capMeters, recording || paused || activeTransition || fault); Visible(padMeters, active);
            Visible(diskBadge, diskMb >= 0 && diskMb < 500);
            diskText.Text = diskMb < 1024 ? Math.Max(0, diskMb).ToString("0", CultureInfo.InvariantCulture) + " MB" : (diskMb / 1024).ToString("0.0", CultureInfo.InvariantCulture) + " GB";
            diskBadge.Background = diskMb < 150 ? RedTint : diskMb < 500 ? AmberTint : Wash;
            diskBadge.BorderBrush = diskMb < 150 ? RedLine : diskMb < 500 ? AmberLine : Faint;
            diskText.Foreground = diskMb < 150 ? Red : diskMb < 500 ? Amber : Quiet;
            PaintMeter(capMic, micDb, tone, recording && !frozen); PaintMeter(capSys, sysDb, tone, recording && !frozen);
            PaintMeter(padMic, micDb, tone, recording && !frozen); PaintMeter(padSys, sysDb, tone, recording && !frozen);
            visControls(capStart, !active && status == "idle", connected && !waiting);
            visControls(capPause, recording || paused || activeTransition, CanPause && !waiting);
            visControls(padPause, recording || paused || activeTransition, CanPause && !waiting);
            if ((string)capPause.ToolTip != (paused ? "继续录音" : "暂停录音"))
            {
                ButtonContent(capPause, paused ? "继续录音" : "暂停录音", paused ? "继续" : "暂停", paused ? "play" : "pause");
                ButtonContent(padPause, paused ? "继续录音" : "暂停录音", null, paused ? "play" : "pause");
            }
            bool allowStopPreempt = CanStop && (!waiting || (pending != null && (pending.Action == "pause" || pending.Action == "resume")));
            visControls(capStop, active, allowStopPreempt); visControls(padStop, active, allowStopPreempt);
            visControls(capNote, active || Dirty, true);
            // The stock Desktop cannot hand a verified window back to us, so the native surface
            // omits 打开会议 instead of offering a button that can only fail.
            visControls(capOpen, false, false);
            UpdateEditor();
            UpdateOrb(tone, msg);
            UpdateClock();
            QueueClamp();
        }
        private static void visControls(Button b, bool show, bool enabled) { Visible(b, show); b.IsEnabled = enabled; }
        private void UpdateEditor()
        {
            if (send == null || editorHint == null) return;
            bool old = draftMeeting != null && draftMeeting != meetingId;
            if (editorPlaceholder != null) Visible(editorPlaceholder, editor.Text.Length == 0);
            send.IsEnabled = CanNote && pending == null && !String.IsNullOrWhiteSpace(editor.Text);
            editor.IsReadOnly = !CanNote || (pending != null && pending.Action == "note");
            editorHint.Text = old ? "草稿来自上一场会议 · 可编辑或清空后保存" : pending != null && pending.Action == "note" ? "正在保存 · 等待回执" :
                !CanNote ? "本场手记暂不可保存" : "Enter 保存 · Shift+Enter 换行";
            if (editorWasActive != editorActive && editorBorder != null)
            {
                editorWasActive = editorActive;
                editorBorder.BorderBrush = editorActive ? Accent : Faint;
            }
        }
        private static void PaintMeter(Rectangle[] bars, double db, Brush tone, bool live)
        {
            int lit = live && db > -55 ? Math.Max(1, Math.Min(5, (int)Math.Ceiling((Math.Min(0, db) + 55) / 11))) : 0;
            for (int i = 0; i < bars.Length; i++)
            { bars[i].Fill = tone; bars[i].Opacity = i < lit ? 1 : .28; bars[i].Height = i < lit ? 12 : 5; }
        }

        private void UpdateOrb(Brush tone, string msg)
        {
            string visual = IsFault || lastError.Length != 0 ? "alert" : (status == "recording" || status == "pausing") ? "wave" : (status == "paused" || status == "resuming") ? "pause" : "mic";
            if (orbVisual != visual)
            {
                orbVisual = visual;
                orb.Effect = Shadow(14, 4, .17);
                if (orbFigure != null) orbFace.Children.Remove(orbFigure);
                if (visual == "alert") { var alert = Label("!", 18, Red); alert.FontWeight = FontWeights.SemiBold; orbFigure = alert; }
                else if (visual == "wave")
                {
                    var wave = Row(); wave.Height = 13;
                    for (int i = 0; i < 3; i++)
                    {
                        var s = new ScaleTransform(1, 1);
                        var bar = new Rectangle { Width = 3, Height = i == 1 ? 13 : 8, RadiusX = 1.5, RadiusY = 1.5, Fill = Red,
                            VerticalAlignment = VerticalAlignment.Center, RenderTransformOrigin = new Point(.5, .5), RenderTransform = s };
                        Add(wave, bar, i == 0 ? 0 : 2);
                        if (SystemParameters.ClientAreaAnimation)
                            s.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(.5, 1, TimeSpan.FromMilliseconds(450))
                            { BeginTime = TimeSpan.FromMilliseconds(i * 130), AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever });
                    }
                    orbFigure = wave;
                    if (SystemParameters.ClientAreaAnimation)
                        ((DropShadowEffect)orb.Effect).BeginAnimation(DropShadowEffect.OpacityProperty,
                            new DoubleAnimation(.10, .28, TimeSpan.FromMilliseconds(1000)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever });
                }
                else orbFigure = VectorIcon(visual, tone, visual == "pause" ? 16 : 20);
                orbFigure.HorizontalAlignment = HorizontalAlignment.Center;
                orbFace.Children.Insert(0, orbFigure);
            }
            orb.Background = IsFault ? RedTint : status == "paused" ? AmberTint : WhiteTint;
            orb.BorderBrush = IsFault || status == "recording" ? RedLine : status == "paused" ? ColorBrush("#f3cf84") : ColorBrush("#d7dde8");
            Visible(orbClock, meetingId != null); Visible(orbNote, notesList.Children.Count != 0 && notesSignature != "");
            SetAccessibleName(orb, "展开录音控制"); orb.ToolTip = msg.Length == 0 ? "展开录音控制" : msg;
        }

        private void UpdateClock()
        {
            // Interpolate only one heartbeat interval; a stalled Host must not look like live audio.
            double current = elapsed + (frozen ? 0 : Math.Min(750, clock.ElapsedMilliseconds - snapshotAt));
            string text = ClockText(current);
            if (orbClock.Text != text) orbClock.Text = capClock.Text = padClock.Text = text;
        }
        private static string ClockText(double milliseconds)
        {
            long seconds = (long)(milliseconds / 1000);
            return (seconds / 60).ToString("00", CultureInfo.InvariantCulture) + ":" + (seconds % 60).ToString("00", CultureInfo.InvariantCulture);
        }
        private void UpdateNotes(object[] rows)
        {
            var entries = new List<KeyValuePair<double, string>>();
            var sig = new StringBuilder();
            if (rows != null)
            {
                for (int i = Math.Max(0, rows.Length - 40); i < rows.Length; i++)
                {
                    var row = rows[i] as Dictionary<string, object>;
                    string id = Wire.Text(row, "id"), text = Shorten(Wire.Text(row, "text"), NoteLimit);
                    if (String.IsNullOrEmpty(id) || text.Length == 0) continue;
                    double ms = Math.Max(0, Math.Min(Wire.Number(Wire.Get(row, "tsMs"), 0), 1e12));
                    entries.Add(new KeyValuePair<double, string>(ms, text));
                    sig.Append(id.Length).Append(':').Append(id).Append(ms.ToString(CultureInfo.InvariantCulture)).Append(':').Append(text.Length).Append(':').Append(text);
                }
            }
            if (notesSignature == sig.ToString()) return;
            notesSignature = sig.ToString(); notesList.Children.Clear();
            if (entries.Count == 0)
            {
                var empty = Label("随手记下本场会议的要点", 12, Quiet); empty.Margin = new Thickness(0, 30, 0, 0); empty.HorizontalAlignment = HorizontalAlignment.Center;
                notesList.Children.Add(empty);
            }
            foreach (var entry in entries)
            {
                var line = new DockPanel(); var stamp = ClockLabel(11); stamp.Text = ClockText(entry.Key); stamp.Foreground = Quiet;
                stamp.VerticalAlignment = VerticalAlignment.Top; stamp.Margin = new Thickness(0, 0, 8, 0); DockPanel.SetDock(stamp, Dock.Left); line.Children.Add(stamp);
                var content = Label(entry.Value, 12, Ink); content.TextWrapping = TextWrapping.Wrap; line.Children.Add(content);
                notesList.Children.Add(new Border { Child = line, Padding = new Thickness(0, 7, 0, 7), BorderBrush = Faint, BorderThickness = new Thickness(0, 0, 0, 1) });
            }
            if (entries.Count > 0) Dispatcher.BeginInvoke(new Action(notesScroll.ScrollToEnd), DispatcherPriority.Loaded);
        }
    }
}
