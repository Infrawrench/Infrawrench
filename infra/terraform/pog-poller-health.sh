#!/bin/bash
exec 3<>/dev/tcp/127.0.0.1/9181
printf 'GET /healthz HTTP/1.0\r\nHost: localhost\r\n\r\n' >&3
read -r version status reason <&3
[[ $version == HTTP/* && $status == 200 ]]
