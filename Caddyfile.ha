# Routing for the high-availability drill stack.
#
# Same hostnames as the development Caddyfile, but the app upstream is a pool of three
# replicas with a shared health check: a replica that is killed leaves the pool as soon as
# two checks fail, and the pool retries a connection that never opened on a live one.
# Requests that already reached a killed replica are not retried — that is the failure the
# drill exists to observe, and the queues in the store are what make it recoverable.
#
# `enroute:8080` is the only place that port is spoken; the proxy is the only public
# listener, and Enroute still publishes nothing (D2).

(app) {
	reverse_proxy app-1:3000 app-2:3000 app-3:3000 {
		lb_policy round_robin
		health_uri /healthz
		health_interval 2s
		health_timeout 1s
		lb_try_duration 30s
		lb_try_interval 250ms
	}
}

(web) {
	# Hooks live under /api/ because a repository may be named "enroute".
	handle /api/* {
		import app
	}

	@git path_regexp git ^/.+/(info/refs|git-upload-pack|git-receive-pack)$
	handle @git {
		reverse_proxy enroute:8080
	}

	handle {
		import app
	}
}

# Enroute's hook target. It signs `ENROUTE_HOOKS_URL`, so that setting and this block
# must name the same string: http://proxy/api/enroute/hooks. It is reachable only on this
# network, which is why the hook URL does not go through a public hostname.
http://proxy {
	handle /api/* {
		import app
	}
	handle {
		respond "korrekt-ha proxy" 200
	}
}

http://github.localhost {
	import web
}

https://github.localhost {
	tls internal
	import web
}

http://api.github.localhost {
	import app
}

https://api.github.localhost {
	tls internal
	import app
}
