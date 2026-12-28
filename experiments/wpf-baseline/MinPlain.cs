using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
public class MinPlainApp
{
    [STAThread]
    public static void Main()
    {
        Application app = new Application();
        Window w = new Window();
        w.Width = 460; w.Height = 480;
        w.ShowInTaskbar = false;
        w.Topmost = true;
        w.Content = new TextBlock { Text = "minimal plain wpf window", FontSize = 18 };
        app.Run(w);
    }
}
