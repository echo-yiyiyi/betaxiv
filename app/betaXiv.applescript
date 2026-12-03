-- betaXiv switch: starts the server if it is off and opens betaXiv; if it is on, offers Open or Stop.
-- Built by ./betaxiv.sh app, which fills in the paths below.
set sh to quoted form of "__BETAXIV_SH__"
set appURL to "__BETAXIV_URL__"
try
	set statusText to do shell script sh & " status"
	if statusText starts with "betaXiv is running" then
		set r to button returned of (display dialog "betaXiv is running at " & appURL & "." buttons {"Stop betaXiv", "Open"} default button "Open" with title "betaXiv" with icon (path to resource "applet.icns"))
		if r is "Stop betaXiv" then
			do shell script sh & " stop"
			display notification "Stopped. Open the betaXiv app to start it again." with title "betaXiv"
			return
		end if
	else
		display notification "Starting…" with title "betaXiv"
		do shell script sh & " start"
	end if
	try
		-- its own window, like a desktop app
		do shell script "open -na 'Google Chrome' --args --app=" & quoted form of appURL
	on error
		open location appURL
	end try
on error errMsg
	display dialog errMsg buttons {"OK"} default button "OK" with title "betaXiv" with icon stop
end try
