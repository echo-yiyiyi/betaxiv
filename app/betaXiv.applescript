-- betaXiv for the Mac. With a remote.conf it is the client of betaXiv's server on another machine:
-- it connects, shows and controls that server, and opens the reading page here. Without one it starts
-- and stops the server on this Mac. Built by ./betaxiv.sh app, which fills in the paths below.
set sh to quoted form of "__BETAXIV_SH__"
set appURL to "__BETAXIV_URL__"
set appIcon to path to resource "applet.icns"
set srvHost to do shell script sh & " where"
if srvHost is not "" then
	remoteClient(sh, appURL, appIcon, srvHost)
else
	localServer(sh, appURL, appIcon)
end if

-- the server runs on srvHost; this Mac reads through an SSH tunnel to it
on remoteClient(sh, appURL, appIcon, srvHost)
	repeat
		try
			try
				set srvInfo to do shell script sh & " server-status"
			on error
				display dialog "Can't reach " & srvHost & ". Check that this Mac is on the campus network, VPN or Tailscale." buttons {"Quit", "Try again"} default button "Try again" cancel button "Quit" with title "betaXiv" with icon caution
				error number 1 -- try again
			end try
			if paragraph 1 of srvInfo is "running" then
				do shell script sh & " start" -- the tunnel; does nothing if it is open
				set d to display dialog "Server: running on " & srvHost & " (" & paragraph 2 of srvInfo & ")." & return & return & "Read in your browser at:" default answer appURL buttons {"Server…", "Phone…", "Read"} default button "Read" with title "betaXiv" with icon appIcon
				set r to button returned of d
				if r is "Read" then
					open location appURL
					exit repeat
				else if r is "Phone…" then
					do shell script sh & " phone" -- a window with the QR code that pairs your phone
					exit repeat
				else
					serverMenu(sh, appIcon, srvHost)
				end if
			else
				display dialog "Server: stopped on " & srvHost & "." buttons {"Quit", "Start server"} default button "Start server" cancel button "Quit" with title "betaXiv" with icon appIcon
				do shell script sh & " server-start"
			end if
		on error errMsg number errNum
			if errNum is -128 then exit repeat -- Quit
			if errNum is not 1 then
				display dialog errMsg buttons {"OK"} default button "OK" with title "betaXiv" with icon stop
				exit repeat
			end if
		end try
	end repeat
end remoteClient

on serverMenu(sh, appIcon, srvHost)
	set choices to {"Restart the server", "Update the server to the latest version", "Show the server log", "Stop the server"}
	set pick to choose from list choices with title "betaXiv" with prompt "Server on " & srvHost & ":" OK button name "Do it" cancel button name "Back"
	if pick is false then return
	set c to item 1 of pick
	if c starts with "Restart" then
		do shell script sh & " server-restart"
	else if c starts with "Update" then
		set out to do shell script sh & " server-update 2>&1"
		display dialog "Updated and restarted." & return & return & out buttons {"OK"} default button "OK" with title "betaXiv" with icon appIcon
	else if c starts with "Show" then
		set f to "/tmp/betaxiv-server-log.txt"
		do shell script sh & " server-logs > " & quoted form of f & " 2>&1; open -e " & quoted form of f
	else
		display dialog "Stop the server on " & srvHost & "? Your phone and this Mac can't read until you start it again." buttons {"Cancel", "Stop"} default button "Cancel" cancel button "Cancel" with title "betaXiv" with icon caution
		do shell script sh & " server-stop"
	end if
end serverMenu

-- the server runs on this Mac
on localServer(sh, appURL, appIcon)
	repeat
		try
			set isOn to (do shell script sh & " status") starts with "betaXiv is running"
			if isOn then
				set d to display dialog "betaXiv is running. Open this link in your browser, or pair your phone (scan a QR code):" default answer appURL buttons {"Stop", "Phone…", "Open in browser"} default button "Open in browser" with title "betaXiv" with icon appIcon
				set r to button returned of d
				if r is "Open in browser" then
					open location appURL
					exit repeat
				else if r is "Phone…" then
					do shell script sh & " phone"
					exit repeat
				else if r is "Stop" then
					do shell script sh & " stop"
				end if
			else
				display dialog "betaXiv is stopped. Starting it also starts phone access, if you set it up." buttons {"Close", "Start"} default button "Start" cancel button "Close" with title "betaXiv" with icon appIcon
				do shell script sh & " start"
			end if
		on error errMsg number errNum
			if errNum is -128 then exit repeat -- Close
			display dialog errMsg buttons {"OK"} default button "OK" with title "betaXiv" with icon stop
			exit repeat
		end try
	end repeat
end localServer
