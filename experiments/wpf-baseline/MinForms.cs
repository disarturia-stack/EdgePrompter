using System;
using System.Drawing;
using System.Windows.Forms;
public class MinFormsApp
{
    [STAThread]
    public static void Main()
    {
        Form f = new Form();
        f.FormBorderStyle = FormBorderStyle.None;
        f.StartPosition = FormStartPosition.Manual;
        f.Location = new Point(200, 200);
        f.Size = new Size(460, 480);
        f.TopMost = true;
        f.ShowInTaskbar = false;
        f.BackColor = Color.FromArgb(255, 253, 243);
        f.Controls.Add(new Label { Text = "minimal winforms window", Font = new Font("Microsoft YaHei UI", 14f), AutoSize = true, Location = new Point(12, 12) });
        Application.Run(f);
    }
}
