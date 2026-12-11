-- betaXiv control panel: start or stop the server, and show the link to open in your browser.
-- Built by ./betaxiv.sh app, which fills in the paths below.
set sh to quoted form of "__BETAXIV_SH__"
set appURL to "__BETAXIV_URL__"
set appIcon to path to resource "applet.icns"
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
				do shell script sh & " phone"  -- a window with the QR code, no browser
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
