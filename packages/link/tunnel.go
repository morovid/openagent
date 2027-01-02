package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"time"

	"golang.org/x/sys/unix"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/fdbased"
	"gvisor.dev/gvisor/pkg/tcpip/link/tun"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

const (
	device     = "openagent"
	tunnelFile = "/dev/net/tun"
	mtu        = 16384
	// How long a program that sends datagrams to a name server may stay silent.
	queryTimeout = 10 * time.Second
)

func isUp() bool {
	found, err := net.InterfaceByName(device)
	return err == nil && found.Flags&net.FlagUp != 0
}

// startTunnel sends all traffic of this container through this program.
func startTunnel(names *names) error {
	if _, err := os.Stat(tunnelFile); errors.Is(err, fs.ErrNotExist) {
		if err := os.MkdirAll("/dev/net", 0o755); err != nil {
			return err
		}
		if err := unix.Mknod(tunnelFile, unix.S_IFCHR|0o600, int(unix.Mkdev(10, 200))); err != nil {
			return fmt.Errorf("create %s: %w", tunnelFile, err)
		}
	}
	fd, err := tun.Open(device)
	if err != nil {
		return fmt.Errorf("open %s: %w", tunnelFile, err)
	}
	link, err := fdbased.New(&fdbased.Options{FDs: []int{fd}, MTU: mtu})
	if err != nil {
		return err
	}
	network := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	const nic = 1
	if err := network.CreateNIC(nic, link); err != nil {
		return errors.New(err.String())
	}
	// It answers for every address there is.
	network.SetPromiscuousMode(nic, true)
	network.SetSpoofing(nic, true)
	network.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, NIC: nic}})
	streams := tcp.NewForwarder(network, 0, 4096, func(request *tcp.ForwarderRequest) {
		forward(request, names)
	})
	network.SetTransportProtocolHandler(tcp.ProtocolNumber, streams.HandlePacket)
	datagrams := udp.NewForwarder(network, func(request *udp.ForwarderRequest) bool {
		return receive(request, names)
	})
	network.SetTransportProtocolHandler(udp.ProtocolNumber, datagrams.HandlePacket)

	if err := os.WriteFile("/etc/resolv.conf", fmt.Appendf(nil, "nameserver %s\n", nameServer), 0o644); err != nil {
		return err
	}
	// Last, because others wait for it.
	return configureDevice()
}

// forward connects to the site first. So a program sees a refused connection when it is not
// allowed, and not one that opens and then breaks.
func forward(request *tcp.ForwarderRequest, names *names) {
	target := request.ID().Local
	site, err := reach(names.host(target.Addr().Unmap()), target.Port())
	if err != nil {
		request.Complete(true)
		return
	}
	var queue waiter.Queue
	endpoint, problem := request.CreateEndpoint(&queue)
	request.Complete(problem != nil)
	if problem != nil {
		site.Close()
		return
	}
	relay(gonet.NewTCPConn(&queue, endpoint), site)
}

// receive handles datagrams. Only questions to name servers get an answer, whichever one is asked.
func receive(request *udp.ForwarderRequest, names *names) bool {
	target := request.ID().Local
	if target.Port() != 53 {
		// Browsers try 443 this way first and then use a normal connection.
		if target.Port() != 443 {
			go reportDatagram(names.host(target.Addr().Unmap()), target.Port())
		}
		return false
	}
	var queue waiter.Queue
	endpoint, problem := request.CreateEndpoint(&queue)
	if problem != nil {
		return true
	}
	conn := gonet.NewUDPConn(&queue, endpoint)
	go func() {
		defer conn.Close()
		buffer := make([]byte, 4096)
		for {
			conn.SetReadDeadline(time.Now().Add(queryTimeout))
			length, err := conn.Read(buffer)
			if err != nil {
				return
			}
			if answer := names.answer(buffer[:length]); answer != nil {
				conn.Write(answer)
			}
		}
	}()
	return true
}

func configureDevice() error {
	socket, err := unix.Socket(unix.AF_INET, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(socket)
	set := func(name string, call uint, change func(*unix.Ifreq) error) error {
		request, err := unix.NewIfreq(name)
		if err != nil {
			return err
		}
		if err := change(request); err != nil {
			return err
		}
		if err := unix.IoctlIfreq(socket, call, request); err != nil {
			return fmt.Errorf("configure %s: %w", name, err)
		}
		return nil
	}
	start := func(request *unix.Ifreq) error {
		request.SetUint16(unix.IFF_UP | unix.IFF_RUNNING)
		return nil
	}
	return errors.Join(
		set("lo", unix.SIOCSIFFLAGS, start),
		set(device, unix.SIOCSIFMTU, func(request *unix.Ifreq) error {
			request.SetUint32(mtu)
			return nil
		}),
		set(device, unix.SIOCSIFADDR, func(request *unix.Ifreq) error {
			return request.SetInet4Addr(ownAddress.AsSlice())
		}),
		set(device, unix.SIOCSIFNETMASK, func(request *unix.Ifreq) error {
			return request.SetInet4Addr([]byte{255, 254, 0, 0})
		}),
		set(device, unix.SIOCSIFFLAGS, start),
		addDefaultRoute(),
	)
}

// addDefaultRoute sends everything to the device, also connections to addresses without a name.
func addDefaultRoute() error {
	found, err := net.InterfaceByName(device)
	if err != nil {
		return err
	}
	socket, err := unix.Socket(unix.AF_NETLINK, unix.SOCK_RAW|unix.SOCK_CLOEXEC, unix.NETLINK_ROUTE)
	if err != nil {
		return err
	}
	defer unix.Close(socket)
	const length = unix.SizeofNlMsghdr + unix.SizeofRtMsg + unix.SizeofRtAttr + 4
	order := binary.NativeEndian
	message := order.AppendUint32(nil, length)
	message = order.AppendUint16(message, unix.RTM_NEWROUTE)
	message = order.AppendUint16(message, unix.NLM_F_REQUEST|unix.NLM_F_CREATE|unix.NLM_F_REPLACE|unix.NLM_F_ACK)
	message = append(message, 0, 0, 0, 0, 0, 0, 0, 0) // sequence number and sender
	message = append(message, unix.AF_INET, 0, 0, 0, unix.RT_TABLE_MAIN, unix.RTPROT_STATIC, unix.RT_SCOPE_LINK, unix.RTN_UNICAST)
	message = append(message, 0, 0, 0, 0) // flags
	message = order.AppendUint16(message, unix.SizeofRtAttr+4)
	message = order.AppendUint16(message, unix.RTA_OIF)
	message = order.AppendUint32(message, uint32(found.Index))
	if err := unix.Sendto(socket, message, 0, &unix.SockaddrNetlink{Family: unix.AF_NETLINK}); err != nil {
		return fmt.Errorf("add the route: %w", err)
	}
	reply := make([]byte, 4096)
	size, _, err := unix.Recvfrom(socket, reply, 0)
	if err != nil {
		return fmt.Errorf("add the route: %w", err)
	}
	if size < unix.SizeofNlMsghdr+4 {
		return errors.New("add the route: unexpected answer")
	}
	// The answer is an error number, and 0 when it worked.
	if code := int32(order.Uint32(reply[unix.SizeofNlMsghdr:])); code != 0 {
		return fmt.Errorf("add the route: %w", unix.Errno(-code))
	}
	return nil
}
