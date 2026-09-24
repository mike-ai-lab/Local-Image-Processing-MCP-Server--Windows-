$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic
$cs=@'
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Net.NetworkInformation;
using System.Diagnostics;
using System.IO;

public class UsageApp : ApplicationContext {
    NotifyIcon tray;
    Form widget;
    Label usage, age, close;
    Timer timer;
    ulong baseBytes, lastBytes;
    bool connected, lastConnected;
    DateTime refreshed;
    double? limit;
    string cfg;
    int dragX, dragY;
    bool dragging;

    public UsageApp(string c) {
        cfg=c;
        LoadCfg();
        tray=new NotifyIcon();
        tray.Icon=SystemIcons.Application;
        tray.Visible=true;
        tray.Text="Hotspot Usage Monitor";

        var menu=new ContextMenuStrip();
        menu.Items.Add("Refresh now",null,(s,e)=>Refresh(true));
        menu.Items.Add("Set usage limit...",null,(s,e)=>SetLimit());
        menu.Items.Add("Reset usage counter",null,(s,e)=>Reset());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Show / hide widget",null,(s,e)=>Toggle());
        menu.Items.Add("Exit",null,(s,e)=>Exit());
        tray.ContextMenuStrip=menu;
        tray.MouseDoubleClick+=(s,e)=>Refresh(true);

        MakeWidget();
        Refresh(true);
        timer=new Timer();
        timer.Interval=1000;
        timer.Tick+=(s,e)=>Refresh(false);
        timer.Start();
    }

    void MakeWidget() {
        widget=new Form();
        widget.FormBorderStyle=FormBorderStyle.None;
        widget.ShowInTaskbar=false;
        widget.TopMost=true;
        widget.StartPosition=FormStartPosition.Manual;
        widget.Size=new Size(240,27);
        widget.Location=new Point(700,50);
        widget.BackColor=Color.White;
        widget.Padding=new Padding(1);
        widget.MouseDown+=(s,e)=>{if(e.Button==MouseButtons.Left){dragX=e.X;dragY=e.Y;dragging=true;}};
        widget.MouseMove+=(s,e)=>{if(dragging){widget.Left+=e.X-dragX;widget.Top+=e.Y-dragY;}};
        widget.MouseUp+=(s,e)=>dragging=false;

        usage=new Label();
        usage.AutoSize=false;
        usage.Location=new Point(8,2);
        usage.Size=new Size(188,23);
        usage.Font=new Font("Segoe UI",8.5f,FontStyle.Regular);
        usage.BackColor=Color.White;
        usage.TextAlign=ContentAlignment.MiddleLeft;

        age=new Label();
        age.AutoSize=false;
        age.Location=new Point(190,3);
        age.Size=new Size(30,21);
        age.Font=new Font("Segoe UI",7.5f,FontStyle.Regular);
        age.ForeColor=Color.Gray;
        age.BackColor=Color.White;
        age.TextAlign=ContentAlignment.MiddleRight;

        close=new Label();
        close.Text="X";
        close.Font=new Font("Segoe UI",8,FontStyle.Regular);
        close.ForeColor=Color.Gray;
        close.AutoSize=false;
        close.TextAlign=ContentAlignment.MiddleCenter;
        close.Location=new Point(220,3);
        close.Size=new Size(18,21);
        close.Cursor=Cursors.Hand;
        close.BackColor=Color.White;
        close.Click+=(s,e)=>widget.Hide();

        widget.Controls.Add(usage);
        widget.Controls.Add(age);
        widget.Controls.Add(close);
        widget.Paint+=(s,e)=>ControlPaint.DrawBorder(e.Graphics,widget.ClientRectangle,Color.Gainsboro,ButtonBorderStyle.Solid);
        widget.Show();
    }

    void LoadCfg() {
        try {
            if(File.Exists(cfg)) {
                string s=File.ReadAllText(cfg).Trim();
                double v;
                if(double.TryParse(s,System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out v)) limit=v;
            }
        } catch {}
    }

    void SaveCfg() {
        File.WriteAllText(cfg,limit.HasValue?limit.Value.ToString(System.Globalization.CultureInfo.InvariantCulture):"");
    }

    ulong Bytes() {
        ulong n=0;
        foreach(var x in NetworkInterface.GetAllNetworkInterfaces()) {
            if(x.NetworkInterfaceType==NetworkInterfaceType.Wireless80211 && x.OperationalStatus==OperationalStatus.Up) {
                var st=x.GetIPStatistics();
                n+=(ulong)st.BytesReceived+(ulong)st.BytesSent;
            }
        }
        return n;
    }

    bool Wifi() {
        try {
            var p=new Process();
            p.StartInfo.FileName="netsh";
            p.StartInfo.Arguments="wlan show interfaces";
            p.StartInfo.UseShellExecute=false;
            p.StartInfo.CreateNoWindow=true;
            p.StartInfo.RedirectStandardOutput=true;
            p.Start();
            string s=p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            return s.IndexOf("connected",StringComparison.OrdinalIgnoreCase)>=0 && s.IndexOf("State",StringComparison.OrdinalIgnoreCase)>=0;
        } catch { return false; }
    }

    void Refresh(bool manual) {
        ulong b=Bytes();
        bool w=Wifi();
        if(!connected || (w && !lastConnected)) baseBytes=b;
        lastBytes=b;
        connected=w;
        lastConnected=w;
        refreshed=DateTime.Now;
        Update();
    }

    void Update() {
        double used=Math.Max(0,(double)(lastBytes-baseBytes))/1e9;
        string text;
        if(!connected) text="Wi-Fi disconnected";
        else if(limit.HasValue) text=used.ToString("0.00")+" / "+limit.Value.ToString("0.##")+" GB";
        else text=used.ToString("0.00")+" GB used";
        usage.Text=text;
        int sec=Math.Max(0,(int)(DateTime.Now-refreshed).TotalSeconds);
        age.Text=sec+"s";
        tray.Text=connected?("Usage: "+used.ToString("0.00")+" GB"):("Wi-Fi disconnected");
    }

    void Toggle() { if(widget.Visible) widget.Hide(); else widget.Show(); }

    void SetLimit() {
        string s=Microsoft.VisualBasic.Interaction.InputBox("Limit in GB (blank = usage only):","Hotspot Usage Monitor",limit.HasValue?limit.Value.ToString():"");
        if(s==null) return;
        if(s.Trim()=="") limit=null;
        else {
            double v;
            if(!double.TryParse(s,out v)||v<0) { MessageBox.Show("Enter a valid GB number."); return; }
            limit=v;
        }
        SaveCfg();
        Update();
    }

    void Reset() { baseBytes=Bytes(); refreshed=DateTime.Now; Update(); }

    void Exit() {
        tray.Visible=false;
        if(timer!=null) timer.Stop();
        widget.Close();
        Application.Exit();
    }
}
'@
Add-Type -TypeDefinition $cs -ReferencedAssemblies @('System.Windows.Forms','System.Drawing','Microsoft.VisualBasic')
$cfg=Join-Path $PSScriptRoot 'settings.txt'
[System.Windows.Forms.Application]::EnableVisualStyles()
[System.Windows.Forms.Application]::SetCompatibleTextRenderingDefault($false)
[System.Windows.Forms.Application]::Run([UsageApp]::new($cfg))
