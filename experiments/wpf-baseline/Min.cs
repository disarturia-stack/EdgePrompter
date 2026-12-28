using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
public class MinApp
{
    [STAThread]
    public static void Main()
    {
        Application app = new Application();
        Window w = new Window();
        w.WindowStyle = WindowStyle.None;
        w.AllowsTransparency = true;
        w.Background = Brushes.Transparent;
        w.Width = 460; w.Height = 480;
        w.ShowInTaskbar = false;
        w.Topmost = true;
        w.Content = new Border { Background = new SolidColorBrush(Color.FromArgb(235, 255, 253, 243)), Child = new TextBlock { Text = "minimal wpf window", FontSize = 18 } };
        app.Run(w);
    }
}
