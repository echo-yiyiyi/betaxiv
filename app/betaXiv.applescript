-- betaXiv control panel: start or stop the server, and show the link to open in your browser.
-- Built by ./betaxiv.sh app, which fills in the paths below.
set sh to quoted form of "__BETAXIV_SH__"
set appURL to "__BETAXIV_URL__"
set appIcon to path to resource "applet.icns"
repeat
	try
		set isOn to (do shell script sh & " status") starts with "betaXiv is running"
		if isOn then
			set host to do shell script sh & " where"
			if host is "" then
				set msg to "betaXiv is running."
			else
				set msg to "betaXiv is running on " & host & "."
			end if
			set d to display dialog msg & " Open this link in your browser, or pair your phone (scan a QR code):" default answer appURL buttons {"More…", "Phone…", "Open in browser"} default button "Open in browser" with title "betaXiv" with icon appIcon
			set r to button returned of d
			if r is "Open in browser" then
				open location appURL
				exit repeat
			else if r is "Phone…" then
				do shell script sh & " phone"  -- a window with the QR code, no browser
				exit repeat
			else if r is "More…" then
				if host is "" then
					set choices to {"Stop betaXiv"}
				else
					set choices to {"Restart betaXiv on " & host, "Update betaXiv on " & host & " (latest version, then restart)", "Show the log on " & host, "Stop betaXiv on " & host & " (your phone stops working too)", "Disconnect this Mac (betaXiv keeps running on " & host & ")"}
				end if
				set pick to choose from list choices with title "betaXiv" with prompt "What should betaXiv do?" OK button name "Do it" cancel button name "Back"
				if pick is not false then
					set c to item 1 of pick
					if c starts with "Stop betaXiv on" then
						display dialog "Stop betaXiv on " & host & "? Your phone and this Mac will not reach it until you start it again here." buttons {"Cancel", "Stop"} default button "Cancel" cancel button "Cancel" with title "betaXiv" with icon caution
						do shell script sh & " server-stop"
					else if c starts with "Restart" then
						do shell script sh & " server-restart"
						display dialog "betaXiv restarted on " & host & "." buttons {"OK"} default button "OK" with title "betaXiv" with icon appIcon
					else if c starts with "Update" then
						set out to do shell script sh & " server-update 2>&1"
						display dialog "betaXiv on " & host & " is up to date and restarted." & return & return & out buttons {"OK"} default button "OK" with title "betaXiv" with icon appIcon
					else if c starts with "Show the log" then
						set f to "/tmp/betaxiv-server-log.txt"
						do shell script sh & " server-logs > " & quoted form of f & " 2>&1; open -e " & quoted form of f
						exit repeat
					else
						do shell script sh & " stop" -- "Stop betaXiv", or disconnect this Mac
					end if
				end if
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
