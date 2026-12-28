using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace EpWpf
{
    public class ApiResult
    {
        public int Status;
        public string Body;
        public ApiResult(int status, string body) { Status = status; Body = body; }
    }

    /// <summary>
    /// Minimal loopback-only HTTP/1.1 JSON API server built on TcpListener
    /// (no http.sys URL ACL / admin rights needed). Compatible with lib/api-server.js.
    /// </summary>
    public class ApiServer
    {
        public delegate ApiResult Handler(string method, string path, string query, Dictionary<string, string> headers, string body);

        private TcpListener _listener;
        private Thread _thread;
        private volatile bool _running;
        private Handler _handler;
        private int _port;

        public int Port { get { return _port; } }

        public bool Start(int preferredPort, int attemptsLeft, Handler handler)
        {
            _handler = handler;
            for (int i = 0; i <= attemptsLeft; i++)
            {
                try
                {
                    TcpListener l = new TcpListener(IPAddress.Loopback, preferredPort + i);
                    l.Start();
                    _listener = l;
                    _port = preferredPort + i;
                    _running = true;
                    _thread = new Thread(AcceptLoop);
                    _thread.IsBackground = true;
                    _thread.Start();
                    return true;
                }
                catch (SocketException)
                {
                    // port in use: try next
                }
            }
            return false;
        }

        public void Stop()
        {
            _running = false;
            try { if (_listener != null) _listener.Stop(); } catch { }
            _listener = null;
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch
                {
                    if (!_running) break;
                    try { Thread.Sleep(10); } catch { }
                }
            }
        }

        private void HandleClient(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 5000;
                using (NetworkStream ns = client.GetStream())
                {
                    byte[] buf = new byte[8192];
                    MemoryStream ms = new MemoryStream();
                    int headerEnd = -1;
                    while (headerEnd < 0 && ms.Length < 65536)
                    {
                        int n = ns.Read(buf, 0, buf.Length);
                        if (n <= 0) break;
                        ms.Write(buf, 0, n);
                        headerEnd = FindHeaderEnd(ms.GetBuffer(), (int)ms.Length);
                    }
                    if (headerEnd < 0) return;
                    byte[] all = ms.ToArray();
                    string head = Encoding.ASCII.GetString(all, 0, headerEnd);
                    string[] lines = head.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;
                    string[] reqLine = lines[0].Split(' ');
                    if (reqLine.Length < 2) return;
                    string method = reqLine[0].ToUpperInvariant();
                    string target = reqLine[1];
                    string path = target;
                    string query = "";
                    int qi = target.IndexOf('?');
                    if (qi >= 0) { path = target.Substring(0, qi); query = target.Substring(qi + 1); }

                    Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int ci = lines[i].IndexOf(':');
                        if (ci <= 0) continue;
                        string k = lines[i].Substring(0, ci).Trim().ToLowerInvariant();
                        string v = lines[i].Substring(ci + 1).Trim();
                        headers[k] = v;
                    }

                    int contentLength = 0;
                    string cl;
                    if (headers.TryGetValue("content-length", out cl)) int.TryParse(cl, out contentLength);
                    if (contentLength < 0) contentLength = 0;
                    if (contentLength > 20 * 1024 * 1024)
                    {
                        WriteResponse(ns, 413, "{\"ok\":false,\"error\":\"payload too large\"}");
                        return;
                    }

                    int bodyStart = headerEnd + 4;
                    byte[] bodyBytes = new byte[contentLength];
                    int copied = Math.Min(contentLength, all.Length - bodyStart);
                    if (copied > 0) Array.Copy(all, bodyStart, bodyBytes, 0, copied);
                    int read = copied;
                    while (read < contentLength)
                    {
                        int n = ns.Read(bodyBytes, read, contentLength - read);
                        if (n <= 0) break;
                        read += n;
                    }
                    string bodyText = contentLength > 0 ? Encoding.UTF8.GetString(bodyBytes, 0, read) : "";

                    ApiResult result;
                    try
                    {
                        result = _handler(method, path, query, headers, bodyText);
                    }
                    catch (Exception ex)
                    {
                        result = new ApiResult(500, MiniJson.Obj("ok", "false", "error", MiniJson.Str(ex.Message)));
                    }
                    WriteResponse(ns, result.Status, result.Body);
                }
            }
            catch
            {
                // ignore client errors
            }
            finally
            {
                try { client.Close(); } catch { }
            }
        }

        private static int FindHeaderEnd(byte[] data, int length)
        {
            for (int i = 0; i + 3 < length; i++)
            {
                if (data[i] == 13 && data[i + 1] == 10 && data[i + 2] == 13 && data[i + 3] == 10) return i;
            }
            return -1;
        }

        private static string Reason(int status)
        {
            switch (status)
            {
                case 200: return "OK";
                case 201: return "Created";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 404: return "Not Found";
                case 413: return "Payload Too Large";
                default: return "Internal Server Error";
            }
        }

        private static void WriteResponse(NetworkStream ns, int status, string json)
        {
            byte[] body = Encoding.UTF8.GetBytes(json ?? "{}");
            string head = "HTTP/1.1 " + status + " " + Reason(status) + "\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Connection: close\r\n\r\n";
            byte[] headBytes = Encoding.ASCII.GetBytes(head);
            ns.Write(headBytes, 0, headBytes.Length);
            ns.Write(body, 0, body.Length);
            ns.Flush();
        }
    }
}
