using System;
using System.IO;
using System.Threading;
using System.Windows;

namespace EpWpf
{
    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            Native.SetProcessDPIAware();

            string baseDir = Environment.GetEnvironmentVariable("EP_BASE_DIR");
            string dataDir = Environment.GetEnvironmentVariable("EP_DATA_DIR");
            if (string.IsNullOrEmpty(baseDir))
            {
                if (!string.IsNullOrEmpty(dataDir))
                {
                    string trimmed = dataDir.TrimEnd('\\', '/');
                    baseDir = Path.GetDirectoryName(trimmed);
                }
                else
                {
                    baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "EdgePrompter");
                }
            }
            string notesDir = !string.IsNullOrEmpty(dataDir) ? dataDir : Path.Combine(baseDir, "notes");

            bool createdNew;
            using (Mutex mutex = new Mutex(true, "Local\\EdgePrompterWpfSingleInstance", out createdNew))
            {
                if (!createdNew)
                {
                    try
                    {
                        EventWaitHandle ev;
                        if (EventWaitHandle.TryOpenExisting("Local\\EdgePrompterWpfShowAll", out ev))
                        {
                            ev.Set();
                            ev.Dispose();
                        }
                    }
                    catch { }
                    return 0;
                }

                using (EventWaitHandle showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\EdgePrompterWpfShowAll"))
                {
                    Application app = new Application();
                    app.ShutdownMode = ShutdownMode.OnExplicitShutdown;
                    EpApp ep = null;
                    app.Startup += delegate
                    {
                        ep = new EpApp(baseDir, notesDir, app.Dispatcher);
                        ep.Start();
                        Thread t = new Thread(delegate()
                        {
                            while (true)
                            {
                                try
                                {
                                    showEvent.WaitOne();
                                    app.Dispatcher.BeginInvoke(new Action(delegate { if (ep != null) ep.ShowAllNotes(); }));
                                }
                                catch { break; }
                            }
                        });
                        t.IsBackground = true;
                        t.Start();
                    };
                    app.Run();
                }
            }
            return 0;
        }
    }
}
