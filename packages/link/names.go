package main

import (
	"net/netip"
	"os"
	"strings"
	"sync"

	"golang.org/x/net/dns/dnsmessage"
)

// Every name gets an address of its own, made up here. A connection to that address tells which
// name the program asked for. Real lookups are up to the engine, so a name can't carry data out.
// The range is reserved for tests of network devices, so no real site uses it.
var (
	ownAddress   = netip.MustParseAddr("198.18.0.1")
	nameServer   = netip.MustParseAddr("198.18.0.2")
	firstAddress = netip.MustParseAddr("198.18.1.0")
	madeUp       = netip.MustParsePrefix("198.18.0.0/15")
	loopback     = netip.MustParseAddr("127.0.0.1")
)

type names struct {
	own       map[string]bool
	mutex     sync.Mutex
	byName    map[string]netip.Addr
	byAddress map[netip.Addr]string
	next      netip.Addr
}

func newNames(ownName string) *names {
	hostname, _ := os.Hostname()
	return &names{
		own:       map[string]bool{"localhost": true, strings.ToLower(hostname): true, ownName: true},
		byName:    map[string]netip.Addr{},
		byAddress: map[netip.Addr]string{},
		next:      firstAddress,
	}
}

// address is invalid once all addresses are used.
func (n *names) address(name string) netip.Addr {
	name = strings.ToLower(strings.TrimSuffix(name, "."))
	if n.own[name] {
		return loopback
	}
	n.mutex.Lock()
	defer n.mutex.Unlock()
	if address, ok := n.byName[name]; ok {
		return address
	}
	if !madeUp.Contains(n.next) {
		return netip.Addr{}
	}
	address := n.next
	n.next = address.Next()
	n.byName[name] = address
	n.byAddress[address] = name
	return address
}

// host is what the engine gets to hear: the name behind a made-up address, or the address itself.
func (n *names) host(address netip.Addr) string {
	n.mutex.Lock()
	defer n.mutex.Unlock()
	if name, ok := n.byAddress[address]; ok {
		return name
	}
	return address.String()
}

// answer replies to a DNS query. It returns nil for anything that isn't one.
func (n *names) answer(query []byte) []byte {
	var parser dnsmessage.Parser
	header, err := parser.Start(query)
	if err != nil || header.Response {
		return nil
	}
	question, err := parser.Question()
	if err != nil {
		return nil
	}
	reply := dnsmessage.Message{
		Header: dnsmessage.Header{
			ID:                 header.ID,
			Response:           true,
			RecursionDesired:   header.RecursionDesired,
			RecursionAvailable: true,
		},
		Questions: []dnsmessage.Question{question},
	}
	switch question.Type {
	case dnsmessage.TypeA:
		address := n.address(question.Name.String())
		if !address.IsValid() {
			reply.RCode = dnsmessage.RCodeServerFailure
			break
		}
		reply.Answers = []dnsmessage.Resource{{
			Header: dnsmessage.ResourceHeader{Name: question.Name, Class: dnsmessage.ClassINET, TTL: 60},
			Body:   &dnsmessage.AResource{A: address.As4()},
		}}
	case dnsmessage.TypePTR:
		reply.RCode = dnsmessage.RCodeNameError
	}
	// Other types, such as IPv6 addresses, get an empty answer, and programs then ask for IPv4.
	packed, err := reply.Pack()
	if err != nil {
		return nil
	}
	return packed
}
