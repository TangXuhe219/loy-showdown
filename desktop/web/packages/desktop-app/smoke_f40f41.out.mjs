import { createRequire as __loyCreateRequire } from 'module'; const require = __loyCreateRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __commonJS = (cb, mod) => function __require2() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all3) => {
  for (var name in all3)
    __defProp(target, name, { get: all3[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// smoke_10b_stubs/tauri_event.mjs
var tauri_event_exports = {};
__export(tauri_event_exports, {
  emit: () => emit,
  emitToSubscriptions: () => emitToSubscriptions,
  listen: () => listen,
  subscriptions: () => subscriptions
});
async function listen(event, cb) {
  subscriptions.push({ event, cb });
  return () => {
  };
}
async function emit(_event, _payload) {
}
function emitToSubscriptions(event, payload) {
  subscriptions.filter((s) => s.event === event).forEach((s) => s.cb({ payload }));
}
var subscriptions;
var init_tauri_event = __esm({
  "smoke_10b_stubs/tauri_event.mjs"() {
    "use strict";
    subscriptions = [];
  }
});

// smoke_10b_stubs/seedDataSource.mjs
var init_seedDataSource = __esm({
  "smoke_10b_stubs/seedDataSource.mjs"() {
    "use strict";
  }
});

// ../../../node_modules/.pnpm/delayed-stream@1.0.0/node_modules/delayed-stream/lib/delayed_stream.js
var require_delayed_stream = __commonJS({
  "../../../node_modules/.pnpm/delayed-stream@1.0.0/node_modules/delayed-stream/lib/delayed_stream.js"(exports, module) {
    var Stream = __require("stream").Stream;
    var util4 = __require("util");
    module.exports = DelayedStream;
    function DelayedStream() {
      this.source = null;
      this.dataSize = 0;
      this.maxDataSize = 1024 * 1024;
      this.pauseStream = true;
      this._maxDataSizeExceeded = false;
      this._released = false;
      this._bufferedEvents = [];
    }
    util4.inherits(DelayedStream, Stream);
    DelayedStream.create = function(source, options) {
      var delayedStream = new this();
      options = options || {};
      for (var option in options) {
        delayedStream[option] = options[option];
      }
      delayedStream.source = source;
      var realEmit = source.emit;
      source.emit = function() {
        delayedStream._handleEmit(arguments);
        return realEmit.apply(source, arguments);
      };
      source.on("error", function() {
      });
      if (delayedStream.pauseStream) {
        source.pause();
      }
      return delayedStream;
    };
    Object.defineProperty(DelayedStream.prototype, "readable", {
      configurable: true,
      enumerable: true,
      get: function() {
        return this.source.readable;
      }
    });
    DelayedStream.prototype.setEncoding = function() {
      return this.source.setEncoding.apply(this.source, arguments);
    };
    DelayedStream.prototype.resume = function() {
      if (!this._released) {
        this.release();
      }
      this.source.resume();
    };
    DelayedStream.prototype.pause = function() {
      this.source.pause();
    };
    DelayedStream.prototype.release = function() {
      this._released = true;
      this._bufferedEvents.forEach(function(args) {
        this.emit.apply(this, args);
      }.bind(this));
      this._bufferedEvents = [];
    };
    DelayedStream.prototype.pipe = function() {
      var r = Stream.prototype.pipe.apply(this, arguments);
      this.resume();
      return r;
    };
    DelayedStream.prototype._handleEmit = function(args) {
      if (this._released) {
        this.emit.apply(this, args);
        return;
      }
      if (args[0] === "data") {
        this.dataSize += args[1].length;
        this._checkIfMaxDataSizeExceeded();
      }
      this._bufferedEvents.push(args);
    };
    DelayedStream.prototype._checkIfMaxDataSizeExceeded = function() {
      if (this._maxDataSizeExceeded) {
        return;
      }
      if (this.dataSize <= this.maxDataSize) {
        return;
      }
      this._maxDataSizeExceeded = true;
      var message = "DelayedStream#maxDataSize of " + this.maxDataSize + " bytes exceeded.";
      this.emit("error", new Error(message));
    };
  }
});

// ../../../node_modules/.pnpm/combined-stream@1.0.8/node_modules/combined-stream/lib/combined_stream.js
var require_combined_stream = __commonJS({
  "../../../node_modules/.pnpm/combined-stream@1.0.8/node_modules/combined-stream/lib/combined_stream.js"(exports, module) {
    var util4 = __require("util");
    var Stream = __require("stream").Stream;
    var DelayedStream = require_delayed_stream();
    module.exports = CombinedStream;
    function CombinedStream() {
      this.writable = false;
      this.readable = true;
      this.dataSize = 0;
      this.maxDataSize = 2 * 1024 * 1024;
      this.pauseStreams = true;
      this._released = false;
      this._streams = [];
      this._currentStream = null;
      this._insideLoop = false;
      this._pendingNext = false;
    }
    util4.inherits(CombinedStream, Stream);
    CombinedStream.create = function(options) {
      var combinedStream = new this();
      options = options || {};
      for (var option in options) {
        combinedStream[option] = options[option];
      }
      return combinedStream;
    };
    CombinedStream.isStreamLike = function(stream4) {
      return typeof stream4 !== "function" && typeof stream4 !== "string" && typeof stream4 !== "boolean" && typeof stream4 !== "number" && !Buffer.isBuffer(stream4);
    };
    CombinedStream.prototype.append = function(stream4) {
      var isStreamLike = CombinedStream.isStreamLike(stream4);
      if (isStreamLike) {
        if (!(stream4 instanceof DelayedStream)) {
          var newStream = DelayedStream.create(stream4, {
            maxDataSize: Infinity,
            pauseStream: this.pauseStreams
          });
          stream4.on("data", this._checkDataSize.bind(this));
          stream4 = newStream;
        }
        this._handleErrors(stream4);
        if (this.pauseStreams) {
          stream4.pause();
        }
      }
      this._streams.push(stream4);
      return this;
    };
    CombinedStream.prototype.pipe = function(dest, options) {
      Stream.prototype.pipe.call(this, dest, options);
      this.resume();
      return dest;
    };
    CombinedStream.prototype._getNext = function() {
      this._currentStream = null;
      if (this._insideLoop) {
        this._pendingNext = true;
        return;
      }
      this._insideLoop = true;
      try {
        do {
          this._pendingNext = false;
          this._realGetNext();
        } while (this._pendingNext);
      } finally {
        this._insideLoop = false;
      }
    };
    CombinedStream.prototype._realGetNext = function() {
      var stream4 = this._streams.shift();
      if (typeof stream4 == "undefined") {
        this.end();
        return;
      }
      if (typeof stream4 !== "function") {
        this._pipeNext(stream4);
        return;
      }
      var getStream = stream4;
      getStream(function(stream5) {
        var isStreamLike = CombinedStream.isStreamLike(stream5);
        if (isStreamLike) {
          stream5.on("data", this._checkDataSize.bind(this));
          this._handleErrors(stream5);
        }
        this._pipeNext(stream5);
      }.bind(this));
    };
    CombinedStream.prototype._pipeNext = function(stream4) {
      this._currentStream = stream4;
      var isStreamLike = CombinedStream.isStreamLike(stream4);
      if (isStreamLike) {
        stream4.on("end", this._getNext.bind(this));
        stream4.pipe(this, { end: false });
        return;
      }
      var value = stream4;
      this.write(value);
      this._getNext();
    };
    CombinedStream.prototype._handleErrors = function(stream4) {
      var self2 = this;
      stream4.on("error", function(err) {
        self2._emitError(err);
      });
    };
    CombinedStream.prototype.write = function(data) {
      this.emit("data", data);
    };
    CombinedStream.prototype.pause = function() {
      if (!this.pauseStreams) {
        return;
      }
      if (this.pauseStreams && this._currentStream && typeof this._currentStream.pause == "function") this._currentStream.pause();
      this.emit("pause");
    };
    CombinedStream.prototype.resume = function() {
      if (!this._released) {
        this._released = true;
        this.writable = true;
        this._getNext();
      }
      if (this.pauseStreams && this._currentStream && typeof this._currentStream.resume == "function") this._currentStream.resume();
      this.emit("resume");
    };
    CombinedStream.prototype.end = function() {
      this._reset();
      this.emit("end");
    };
    CombinedStream.prototype.destroy = function() {
      this._reset();
      this.emit("close");
    };
    CombinedStream.prototype._reset = function() {
      this.writable = false;
      this._streams = [];
      this._currentStream = null;
    };
    CombinedStream.prototype._checkDataSize = function() {
      this._updateDataSize();
      if (this.dataSize <= this.maxDataSize) {
        return;
      }
      var message = "DelayedStream#maxDataSize of " + this.maxDataSize + " bytes exceeded.";
      this._emitError(new Error(message));
    };
    CombinedStream.prototype._updateDataSize = function() {
      this.dataSize = 0;
      var self2 = this;
      this._streams.forEach(function(stream4) {
        if (!stream4.dataSize) {
          return;
        }
        self2.dataSize += stream4.dataSize;
      });
      if (this._currentStream && this._currentStream.dataSize) {
        this.dataSize += this._currentStream.dataSize;
      }
    };
    CombinedStream.prototype._emitError = function(err) {
      this._reset();
      this.emit("error", err);
    };
  }
});

// ../../../node_modules/.pnpm/mime-db@1.52.0/node_modules/mime-db/db.json
var require_db = __commonJS({
  "../../../node_modules/.pnpm/mime-db@1.52.0/node_modules/mime-db/db.json"(exports, module) {
    module.exports = {
      "application/1d-interleaved-parityfec": {
        source: "iana"
      },
      "application/3gpdash-qoe-report+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/3gpp-ims+xml": {
        source: "iana",
        compressible: true
      },
      "application/3gpphal+json": {
        source: "iana",
        compressible: true
      },
      "application/3gpphalforms+json": {
        source: "iana",
        compressible: true
      },
      "application/a2l": {
        source: "iana"
      },
      "application/ace+cbor": {
        source: "iana"
      },
      "application/activemessage": {
        source: "iana"
      },
      "application/activity+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-costmap+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-costmapfilter+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-directory+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-endpointcost+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-endpointcostparams+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-endpointprop+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-endpointpropparams+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-error+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-networkmap+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-networkmapfilter+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-updatestreamcontrol+json": {
        source: "iana",
        compressible: true
      },
      "application/alto-updatestreamparams+json": {
        source: "iana",
        compressible: true
      },
      "application/aml": {
        source: "iana"
      },
      "application/andrew-inset": {
        source: "iana",
        extensions: ["ez"]
      },
      "application/applefile": {
        source: "iana"
      },
      "application/applixware": {
        source: "apache",
        extensions: ["aw"]
      },
      "application/at+jwt": {
        source: "iana"
      },
      "application/atf": {
        source: "iana"
      },
      "application/atfx": {
        source: "iana"
      },
      "application/atom+xml": {
        source: "iana",
        compressible: true,
        extensions: ["atom"]
      },
      "application/atomcat+xml": {
        source: "iana",
        compressible: true,
        extensions: ["atomcat"]
      },
      "application/atomdeleted+xml": {
        source: "iana",
        compressible: true,
        extensions: ["atomdeleted"]
      },
      "application/atomicmail": {
        source: "iana"
      },
      "application/atomsvc+xml": {
        source: "iana",
        compressible: true,
        extensions: ["atomsvc"]
      },
      "application/atsc-dwd+xml": {
        source: "iana",
        compressible: true,
        extensions: ["dwd"]
      },
      "application/atsc-dynamic-event-message": {
        source: "iana"
      },
      "application/atsc-held+xml": {
        source: "iana",
        compressible: true,
        extensions: ["held"]
      },
      "application/atsc-rdt+json": {
        source: "iana",
        compressible: true
      },
      "application/atsc-rsat+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rsat"]
      },
      "application/atxml": {
        source: "iana"
      },
      "application/auth-policy+xml": {
        source: "iana",
        compressible: true
      },
      "application/bacnet-xdd+zip": {
        source: "iana",
        compressible: false
      },
      "application/batch-smtp": {
        source: "iana"
      },
      "application/bdoc": {
        compressible: false,
        extensions: ["bdoc"]
      },
      "application/beep+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/calendar+json": {
        source: "iana",
        compressible: true
      },
      "application/calendar+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xcs"]
      },
      "application/call-completion": {
        source: "iana"
      },
      "application/cals-1840": {
        source: "iana"
      },
      "application/captive+json": {
        source: "iana",
        compressible: true
      },
      "application/cbor": {
        source: "iana"
      },
      "application/cbor-seq": {
        source: "iana"
      },
      "application/cccex": {
        source: "iana"
      },
      "application/ccmp+xml": {
        source: "iana",
        compressible: true
      },
      "application/ccxml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["ccxml"]
      },
      "application/cdfx+xml": {
        source: "iana",
        compressible: true,
        extensions: ["cdfx"]
      },
      "application/cdmi-capability": {
        source: "iana",
        extensions: ["cdmia"]
      },
      "application/cdmi-container": {
        source: "iana",
        extensions: ["cdmic"]
      },
      "application/cdmi-domain": {
        source: "iana",
        extensions: ["cdmid"]
      },
      "application/cdmi-object": {
        source: "iana",
        extensions: ["cdmio"]
      },
      "application/cdmi-queue": {
        source: "iana",
        extensions: ["cdmiq"]
      },
      "application/cdni": {
        source: "iana"
      },
      "application/cea": {
        source: "iana"
      },
      "application/cea-2018+xml": {
        source: "iana",
        compressible: true
      },
      "application/cellml+xml": {
        source: "iana",
        compressible: true
      },
      "application/cfw": {
        source: "iana"
      },
      "application/city+json": {
        source: "iana",
        compressible: true
      },
      "application/clr": {
        source: "iana"
      },
      "application/clue+xml": {
        source: "iana",
        compressible: true
      },
      "application/clue_info+xml": {
        source: "iana",
        compressible: true
      },
      "application/cms": {
        source: "iana"
      },
      "application/cnrp+xml": {
        source: "iana",
        compressible: true
      },
      "application/coap-group+json": {
        source: "iana",
        compressible: true
      },
      "application/coap-payload": {
        source: "iana"
      },
      "application/commonground": {
        source: "iana"
      },
      "application/conference-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/cose": {
        source: "iana"
      },
      "application/cose-key": {
        source: "iana"
      },
      "application/cose-key-set": {
        source: "iana"
      },
      "application/cpl+xml": {
        source: "iana",
        compressible: true,
        extensions: ["cpl"]
      },
      "application/csrattrs": {
        source: "iana"
      },
      "application/csta+xml": {
        source: "iana",
        compressible: true
      },
      "application/cstadata+xml": {
        source: "iana",
        compressible: true
      },
      "application/csvm+json": {
        source: "iana",
        compressible: true
      },
      "application/cu-seeme": {
        source: "apache",
        extensions: ["cu"]
      },
      "application/cwt": {
        source: "iana"
      },
      "application/cybercash": {
        source: "iana"
      },
      "application/dart": {
        compressible: true
      },
      "application/dash+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mpd"]
      },
      "application/dash-patch+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mpp"]
      },
      "application/dashdelta": {
        source: "iana"
      },
      "application/davmount+xml": {
        source: "iana",
        compressible: true,
        extensions: ["davmount"]
      },
      "application/dca-rft": {
        source: "iana"
      },
      "application/dcd": {
        source: "iana"
      },
      "application/dec-dx": {
        source: "iana"
      },
      "application/dialog-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/dicom": {
        source: "iana"
      },
      "application/dicom+json": {
        source: "iana",
        compressible: true
      },
      "application/dicom+xml": {
        source: "iana",
        compressible: true
      },
      "application/dii": {
        source: "iana"
      },
      "application/dit": {
        source: "iana"
      },
      "application/dns": {
        source: "iana"
      },
      "application/dns+json": {
        source: "iana",
        compressible: true
      },
      "application/dns-message": {
        source: "iana"
      },
      "application/docbook+xml": {
        source: "apache",
        compressible: true,
        extensions: ["dbk"]
      },
      "application/dots+cbor": {
        source: "iana"
      },
      "application/dskpp+xml": {
        source: "iana",
        compressible: true
      },
      "application/dssc+der": {
        source: "iana",
        extensions: ["dssc"]
      },
      "application/dssc+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xdssc"]
      },
      "application/dvcs": {
        source: "iana"
      },
      "application/ecmascript": {
        source: "iana",
        compressible: true,
        extensions: ["es", "ecma"]
      },
      "application/edi-consent": {
        source: "iana"
      },
      "application/edi-x12": {
        source: "iana",
        compressible: false
      },
      "application/edifact": {
        source: "iana",
        compressible: false
      },
      "application/efi": {
        source: "iana"
      },
      "application/elm+json": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/elm+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.cap+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/emergencycalldata.comment+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.control+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.deviceinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.ecall.msd": {
        source: "iana"
      },
      "application/emergencycalldata.providerinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.serviceinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.subscriberinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/emergencycalldata.veds+xml": {
        source: "iana",
        compressible: true
      },
      "application/emma+xml": {
        source: "iana",
        compressible: true,
        extensions: ["emma"]
      },
      "application/emotionml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["emotionml"]
      },
      "application/encaprtp": {
        source: "iana"
      },
      "application/epp+xml": {
        source: "iana",
        compressible: true
      },
      "application/epub+zip": {
        source: "iana",
        compressible: false,
        extensions: ["epub"]
      },
      "application/eshop": {
        source: "iana"
      },
      "application/exi": {
        source: "iana",
        extensions: ["exi"]
      },
      "application/expect-ct-report+json": {
        source: "iana",
        compressible: true
      },
      "application/express": {
        source: "iana",
        extensions: ["exp"]
      },
      "application/fastinfoset": {
        source: "iana"
      },
      "application/fastsoap": {
        source: "iana"
      },
      "application/fdt+xml": {
        source: "iana",
        compressible: true,
        extensions: ["fdt"]
      },
      "application/fhir+json": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/fhir+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/fido.trusted-apps+json": {
        compressible: true
      },
      "application/fits": {
        source: "iana"
      },
      "application/flexfec": {
        source: "iana"
      },
      "application/font-sfnt": {
        source: "iana"
      },
      "application/font-tdpfr": {
        source: "iana",
        extensions: ["pfr"]
      },
      "application/font-woff": {
        source: "iana",
        compressible: false
      },
      "application/framework-attributes+xml": {
        source: "iana",
        compressible: true
      },
      "application/geo+json": {
        source: "iana",
        compressible: true,
        extensions: ["geojson"]
      },
      "application/geo+json-seq": {
        source: "iana"
      },
      "application/geopackage+sqlite3": {
        source: "iana"
      },
      "application/geoxacml+xml": {
        source: "iana",
        compressible: true
      },
      "application/gltf-buffer": {
        source: "iana"
      },
      "application/gml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["gml"]
      },
      "application/gpx+xml": {
        source: "apache",
        compressible: true,
        extensions: ["gpx"]
      },
      "application/gxf": {
        source: "apache",
        extensions: ["gxf"]
      },
      "application/gzip": {
        source: "iana",
        compressible: false,
        extensions: ["gz"]
      },
      "application/h224": {
        source: "iana"
      },
      "application/held+xml": {
        source: "iana",
        compressible: true
      },
      "application/hjson": {
        extensions: ["hjson"]
      },
      "application/http": {
        source: "iana"
      },
      "application/hyperstudio": {
        source: "iana",
        extensions: ["stk"]
      },
      "application/ibe-key-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/ibe-pkg-reply+xml": {
        source: "iana",
        compressible: true
      },
      "application/ibe-pp-data": {
        source: "iana"
      },
      "application/iges": {
        source: "iana"
      },
      "application/im-iscomposing+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/index": {
        source: "iana"
      },
      "application/index.cmd": {
        source: "iana"
      },
      "application/index.obj": {
        source: "iana"
      },
      "application/index.response": {
        source: "iana"
      },
      "application/index.vnd": {
        source: "iana"
      },
      "application/inkml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["ink", "inkml"]
      },
      "application/iotp": {
        source: "iana"
      },
      "application/ipfix": {
        source: "iana",
        extensions: ["ipfix"]
      },
      "application/ipp": {
        source: "iana"
      },
      "application/isup": {
        source: "iana"
      },
      "application/its+xml": {
        source: "iana",
        compressible: true,
        extensions: ["its"]
      },
      "application/java-archive": {
        source: "apache",
        compressible: false,
        extensions: ["jar", "war", "ear"]
      },
      "application/java-serialized-object": {
        source: "apache",
        compressible: false,
        extensions: ["ser"]
      },
      "application/java-vm": {
        source: "apache",
        compressible: false,
        extensions: ["class"]
      },
      "application/javascript": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["js", "mjs"]
      },
      "application/jf2feed+json": {
        source: "iana",
        compressible: true
      },
      "application/jose": {
        source: "iana"
      },
      "application/jose+json": {
        source: "iana",
        compressible: true
      },
      "application/jrd+json": {
        source: "iana",
        compressible: true
      },
      "application/jscalendar+json": {
        source: "iana",
        compressible: true
      },
      "application/json": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["json", "map"]
      },
      "application/json-patch+json": {
        source: "iana",
        compressible: true
      },
      "application/json-seq": {
        source: "iana"
      },
      "application/json5": {
        extensions: ["json5"]
      },
      "application/jsonml+json": {
        source: "apache",
        compressible: true,
        extensions: ["jsonml"]
      },
      "application/jwk+json": {
        source: "iana",
        compressible: true
      },
      "application/jwk-set+json": {
        source: "iana",
        compressible: true
      },
      "application/jwt": {
        source: "iana"
      },
      "application/kpml-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/kpml-response+xml": {
        source: "iana",
        compressible: true
      },
      "application/ld+json": {
        source: "iana",
        compressible: true,
        extensions: ["jsonld"]
      },
      "application/lgr+xml": {
        source: "iana",
        compressible: true,
        extensions: ["lgr"]
      },
      "application/link-format": {
        source: "iana"
      },
      "application/load-control+xml": {
        source: "iana",
        compressible: true
      },
      "application/lost+xml": {
        source: "iana",
        compressible: true,
        extensions: ["lostxml"]
      },
      "application/lostsync+xml": {
        source: "iana",
        compressible: true
      },
      "application/lpf+zip": {
        source: "iana",
        compressible: false
      },
      "application/lxf": {
        source: "iana"
      },
      "application/mac-binhex40": {
        source: "iana",
        extensions: ["hqx"]
      },
      "application/mac-compactpro": {
        source: "apache",
        extensions: ["cpt"]
      },
      "application/macwriteii": {
        source: "iana"
      },
      "application/mads+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mads"]
      },
      "application/manifest+json": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["webmanifest"]
      },
      "application/marc": {
        source: "iana",
        extensions: ["mrc"]
      },
      "application/marcxml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mrcx"]
      },
      "application/mathematica": {
        source: "iana",
        extensions: ["ma", "nb", "mb"]
      },
      "application/mathml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mathml"]
      },
      "application/mathml-content+xml": {
        source: "iana",
        compressible: true
      },
      "application/mathml-presentation+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-associated-procedure-description+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-deregister+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-envelope+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-msk+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-msk-response+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-protection-description+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-reception-report+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-register+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-register-response+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-schedule+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbms-user-service-description+xml": {
        source: "iana",
        compressible: true
      },
      "application/mbox": {
        source: "iana",
        extensions: ["mbox"]
      },
      "application/media-policy-dataset+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mpf"]
      },
      "application/media_control+xml": {
        source: "iana",
        compressible: true
      },
      "application/mediaservercontrol+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mscml"]
      },
      "application/merge-patch+json": {
        source: "iana",
        compressible: true
      },
      "application/metalink+xml": {
        source: "apache",
        compressible: true,
        extensions: ["metalink"]
      },
      "application/metalink4+xml": {
        source: "iana",
        compressible: true,
        extensions: ["meta4"]
      },
      "application/mets+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mets"]
      },
      "application/mf4": {
        source: "iana"
      },
      "application/mikey": {
        source: "iana"
      },
      "application/mipc": {
        source: "iana"
      },
      "application/missing-blocks+cbor-seq": {
        source: "iana"
      },
      "application/mmt-aei+xml": {
        source: "iana",
        compressible: true,
        extensions: ["maei"]
      },
      "application/mmt-usd+xml": {
        source: "iana",
        compressible: true,
        extensions: ["musd"]
      },
      "application/mods+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mods"]
      },
      "application/moss-keys": {
        source: "iana"
      },
      "application/moss-signature": {
        source: "iana"
      },
      "application/mosskey-data": {
        source: "iana"
      },
      "application/mosskey-request": {
        source: "iana"
      },
      "application/mp21": {
        source: "iana",
        extensions: ["m21", "mp21"]
      },
      "application/mp4": {
        source: "iana",
        extensions: ["mp4s", "m4p"]
      },
      "application/mpeg4-generic": {
        source: "iana"
      },
      "application/mpeg4-iod": {
        source: "iana"
      },
      "application/mpeg4-iod-xmt": {
        source: "iana"
      },
      "application/mrb-consumer+xml": {
        source: "iana",
        compressible: true
      },
      "application/mrb-publish+xml": {
        source: "iana",
        compressible: true
      },
      "application/msc-ivr+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/msc-mixer+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/msword": {
        source: "iana",
        compressible: false,
        extensions: ["doc", "dot"]
      },
      "application/mud+json": {
        source: "iana",
        compressible: true
      },
      "application/multipart-core": {
        source: "iana"
      },
      "application/mxf": {
        source: "iana",
        extensions: ["mxf"]
      },
      "application/n-quads": {
        source: "iana",
        extensions: ["nq"]
      },
      "application/n-triples": {
        source: "iana",
        extensions: ["nt"]
      },
      "application/nasdata": {
        source: "iana"
      },
      "application/news-checkgroups": {
        source: "iana",
        charset: "US-ASCII"
      },
      "application/news-groupinfo": {
        source: "iana",
        charset: "US-ASCII"
      },
      "application/news-transmission": {
        source: "iana"
      },
      "application/nlsml+xml": {
        source: "iana",
        compressible: true
      },
      "application/node": {
        source: "iana",
        extensions: ["cjs"]
      },
      "application/nss": {
        source: "iana"
      },
      "application/oauth-authz-req+jwt": {
        source: "iana"
      },
      "application/oblivious-dns-message": {
        source: "iana"
      },
      "application/ocsp-request": {
        source: "iana"
      },
      "application/ocsp-response": {
        source: "iana"
      },
      "application/octet-stream": {
        source: "iana",
        compressible: false,
        extensions: ["bin", "dms", "lrf", "mar", "so", "dist", "distz", "pkg", "bpk", "dump", "elc", "deploy", "exe", "dll", "deb", "dmg", "iso", "img", "msi", "msp", "msm", "buffer"]
      },
      "application/oda": {
        source: "iana",
        extensions: ["oda"]
      },
      "application/odm+xml": {
        source: "iana",
        compressible: true
      },
      "application/odx": {
        source: "iana"
      },
      "application/oebps-package+xml": {
        source: "iana",
        compressible: true,
        extensions: ["opf"]
      },
      "application/ogg": {
        source: "iana",
        compressible: false,
        extensions: ["ogx"]
      },
      "application/omdoc+xml": {
        source: "apache",
        compressible: true,
        extensions: ["omdoc"]
      },
      "application/onenote": {
        source: "apache",
        extensions: ["onetoc", "onetoc2", "onetmp", "onepkg"]
      },
      "application/opc-nodeset+xml": {
        source: "iana",
        compressible: true
      },
      "application/oscore": {
        source: "iana"
      },
      "application/oxps": {
        source: "iana",
        extensions: ["oxps"]
      },
      "application/p21": {
        source: "iana"
      },
      "application/p21+zip": {
        source: "iana",
        compressible: false
      },
      "application/p2p-overlay+xml": {
        source: "iana",
        compressible: true,
        extensions: ["relo"]
      },
      "application/parityfec": {
        source: "iana"
      },
      "application/passport": {
        source: "iana"
      },
      "application/patch-ops-error+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xer"]
      },
      "application/pdf": {
        source: "iana",
        compressible: false,
        extensions: ["pdf"]
      },
      "application/pdx": {
        source: "iana"
      },
      "application/pem-certificate-chain": {
        source: "iana"
      },
      "application/pgp-encrypted": {
        source: "iana",
        compressible: false,
        extensions: ["pgp"]
      },
      "application/pgp-keys": {
        source: "iana",
        extensions: ["asc"]
      },
      "application/pgp-signature": {
        source: "iana",
        extensions: ["asc", "sig"]
      },
      "application/pics-rules": {
        source: "apache",
        extensions: ["prf"]
      },
      "application/pidf+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/pidf-diff+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/pkcs10": {
        source: "iana",
        extensions: ["p10"]
      },
      "application/pkcs12": {
        source: "iana"
      },
      "application/pkcs7-mime": {
        source: "iana",
        extensions: ["p7m", "p7c"]
      },
      "application/pkcs7-signature": {
        source: "iana",
        extensions: ["p7s"]
      },
      "application/pkcs8": {
        source: "iana",
        extensions: ["p8"]
      },
      "application/pkcs8-encrypted": {
        source: "iana"
      },
      "application/pkix-attr-cert": {
        source: "iana",
        extensions: ["ac"]
      },
      "application/pkix-cert": {
        source: "iana",
        extensions: ["cer"]
      },
      "application/pkix-crl": {
        source: "iana",
        extensions: ["crl"]
      },
      "application/pkix-pkipath": {
        source: "iana",
        extensions: ["pkipath"]
      },
      "application/pkixcmp": {
        source: "iana",
        extensions: ["pki"]
      },
      "application/pls+xml": {
        source: "iana",
        compressible: true,
        extensions: ["pls"]
      },
      "application/poc-settings+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/postscript": {
        source: "iana",
        compressible: true,
        extensions: ["ai", "eps", "ps"]
      },
      "application/ppsp-tracker+json": {
        source: "iana",
        compressible: true
      },
      "application/problem+json": {
        source: "iana",
        compressible: true
      },
      "application/problem+xml": {
        source: "iana",
        compressible: true
      },
      "application/provenance+xml": {
        source: "iana",
        compressible: true,
        extensions: ["provx"]
      },
      "application/prs.alvestrand.titrax-sheet": {
        source: "iana"
      },
      "application/prs.cww": {
        source: "iana",
        extensions: ["cww"]
      },
      "application/prs.cyn": {
        source: "iana",
        charset: "7-BIT"
      },
      "application/prs.hpub+zip": {
        source: "iana",
        compressible: false
      },
      "application/prs.nprend": {
        source: "iana"
      },
      "application/prs.plucker": {
        source: "iana"
      },
      "application/prs.rdf-xml-crypt": {
        source: "iana"
      },
      "application/prs.xsf+xml": {
        source: "iana",
        compressible: true
      },
      "application/pskc+xml": {
        source: "iana",
        compressible: true,
        extensions: ["pskcxml"]
      },
      "application/pvd+json": {
        source: "iana",
        compressible: true
      },
      "application/qsig": {
        source: "iana"
      },
      "application/raml+yaml": {
        compressible: true,
        extensions: ["raml"]
      },
      "application/raptorfec": {
        source: "iana"
      },
      "application/rdap+json": {
        source: "iana",
        compressible: true
      },
      "application/rdf+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rdf", "owl"]
      },
      "application/reginfo+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rif"]
      },
      "application/relax-ng-compact-syntax": {
        source: "iana",
        extensions: ["rnc"]
      },
      "application/remote-printing": {
        source: "iana"
      },
      "application/reputon+json": {
        source: "iana",
        compressible: true
      },
      "application/resource-lists+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rl"]
      },
      "application/resource-lists-diff+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rld"]
      },
      "application/rfc+xml": {
        source: "iana",
        compressible: true
      },
      "application/riscos": {
        source: "iana"
      },
      "application/rlmi+xml": {
        source: "iana",
        compressible: true
      },
      "application/rls-services+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rs"]
      },
      "application/route-apd+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rapd"]
      },
      "application/route-s-tsid+xml": {
        source: "iana",
        compressible: true,
        extensions: ["sls"]
      },
      "application/route-usd+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rusd"]
      },
      "application/rpki-ghostbusters": {
        source: "iana",
        extensions: ["gbr"]
      },
      "application/rpki-manifest": {
        source: "iana",
        extensions: ["mft"]
      },
      "application/rpki-publication": {
        source: "iana"
      },
      "application/rpki-roa": {
        source: "iana",
        extensions: ["roa"]
      },
      "application/rpki-updown": {
        source: "iana"
      },
      "application/rsd+xml": {
        source: "apache",
        compressible: true,
        extensions: ["rsd"]
      },
      "application/rss+xml": {
        source: "apache",
        compressible: true,
        extensions: ["rss"]
      },
      "application/rtf": {
        source: "iana",
        compressible: true,
        extensions: ["rtf"]
      },
      "application/rtploopback": {
        source: "iana"
      },
      "application/rtx": {
        source: "iana"
      },
      "application/samlassertion+xml": {
        source: "iana",
        compressible: true
      },
      "application/samlmetadata+xml": {
        source: "iana",
        compressible: true
      },
      "application/sarif+json": {
        source: "iana",
        compressible: true
      },
      "application/sarif-external-properties+json": {
        source: "iana",
        compressible: true
      },
      "application/sbe": {
        source: "iana"
      },
      "application/sbml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["sbml"]
      },
      "application/scaip+xml": {
        source: "iana",
        compressible: true
      },
      "application/scim+json": {
        source: "iana",
        compressible: true
      },
      "application/scvp-cv-request": {
        source: "iana",
        extensions: ["scq"]
      },
      "application/scvp-cv-response": {
        source: "iana",
        extensions: ["scs"]
      },
      "application/scvp-vp-request": {
        source: "iana",
        extensions: ["spq"]
      },
      "application/scvp-vp-response": {
        source: "iana",
        extensions: ["spp"]
      },
      "application/sdp": {
        source: "iana",
        extensions: ["sdp"]
      },
      "application/secevent+jwt": {
        source: "iana"
      },
      "application/senml+cbor": {
        source: "iana"
      },
      "application/senml+json": {
        source: "iana",
        compressible: true
      },
      "application/senml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["senmlx"]
      },
      "application/senml-etch+cbor": {
        source: "iana"
      },
      "application/senml-etch+json": {
        source: "iana",
        compressible: true
      },
      "application/senml-exi": {
        source: "iana"
      },
      "application/sensml+cbor": {
        source: "iana"
      },
      "application/sensml+json": {
        source: "iana",
        compressible: true
      },
      "application/sensml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["sensmlx"]
      },
      "application/sensml-exi": {
        source: "iana"
      },
      "application/sep+xml": {
        source: "iana",
        compressible: true
      },
      "application/sep-exi": {
        source: "iana"
      },
      "application/session-info": {
        source: "iana"
      },
      "application/set-payment": {
        source: "iana"
      },
      "application/set-payment-initiation": {
        source: "iana",
        extensions: ["setpay"]
      },
      "application/set-registration": {
        source: "iana"
      },
      "application/set-registration-initiation": {
        source: "iana",
        extensions: ["setreg"]
      },
      "application/sgml": {
        source: "iana"
      },
      "application/sgml-open-catalog": {
        source: "iana"
      },
      "application/shf+xml": {
        source: "iana",
        compressible: true,
        extensions: ["shf"]
      },
      "application/sieve": {
        source: "iana",
        extensions: ["siv", "sieve"]
      },
      "application/simple-filter+xml": {
        source: "iana",
        compressible: true
      },
      "application/simple-message-summary": {
        source: "iana"
      },
      "application/simplesymbolcontainer": {
        source: "iana"
      },
      "application/sipc": {
        source: "iana"
      },
      "application/slate": {
        source: "iana"
      },
      "application/smil": {
        source: "iana"
      },
      "application/smil+xml": {
        source: "iana",
        compressible: true,
        extensions: ["smi", "smil"]
      },
      "application/smpte336m": {
        source: "iana"
      },
      "application/soap+fastinfoset": {
        source: "iana"
      },
      "application/soap+xml": {
        source: "iana",
        compressible: true
      },
      "application/sparql-query": {
        source: "iana",
        extensions: ["rq"]
      },
      "application/sparql-results+xml": {
        source: "iana",
        compressible: true,
        extensions: ["srx"]
      },
      "application/spdx+json": {
        source: "iana",
        compressible: true
      },
      "application/spirits-event+xml": {
        source: "iana",
        compressible: true
      },
      "application/sql": {
        source: "iana"
      },
      "application/srgs": {
        source: "iana",
        extensions: ["gram"]
      },
      "application/srgs+xml": {
        source: "iana",
        compressible: true,
        extensions: ["grxml"]
      },
      "application/sru+xml": {
        source: "iana",
        compressible: true,
        extensions: ["sru"]
      },
      "application/ssdl+xml": {
        source: "apache",
        compressible: true,
        extensions: ["ssdl"]
      },
      "application/ssml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["ssml"]
      },
      "application/stix+json": {
        source: "iana",
        compressible: true
      },
      "application/swid+xml": {
        source: "iana",
        compressible: true,
        extensions: ["swidtag"]
      },
      "application/tamp-apex-update": {
        source: "iana"
      },
      "application/tamp-apex-update-confirm": {
        source: "iana"
      },
      "application/tamp-community-update": {
        source: "iana"
      },
      "application/tamp-community-update-confirm": {
        source: "iana"
      },
      "application/tamp-error": {
        source: "iana"
      },
      "application/tamp-sequence-adjust": {
        source: "iana"
      },
      "application/tamp-sequence-adjust-confirm": {
        source: "iana"
      },
      "application/tamp-status-query": {
        source: "iana"
      },
      "application/tamp-status-response": {
        source: "iana"
      },
      "application/tamp-update": {
        source: "iana"
      },
      "application/tamp-update-confirm": {
        source: "iana"
      },
      "application/tar": {
        compressible: true
      },
      "application/taxii+json": {
        source: "iana",
        compressible: true
      },
      "application/td+json": {
        source: "iana",
        compressible: true
      },
      "application/tei+xml": {
        source: "iana",
        compressible: true,
        extensions: ["tei", "teicorpus"]
      },
      "application/tetra_isi": {
        source: "iana"
      },
      "application/thraud+xml": {
        source: "iana",
        compressible: true,
        extensions: ["tfi"]
      },
      "application/timestamp-query": {
        source: "iana"
      },
      "application/timestamp-reply": {
        source: "iana"
      },
      "application/timestamped-data": {
        source: "iana",
        extensions: ["tsd"]
      },
      "application/tlsrpt+gzip": {
        source: "iana"
      },
      "application/tlsrpt+json": {
        source: "iana",
        compressible: true
      },
      "application/tnauthlist": {
        source: "iana"
      },
      "application/token-introspection+jwt": {
        source: "iana"
      },
      "application/toml": {
        compressible: true,
        extensions: ["toml"]
      },
      "application/trickle-ice-sdpfrag": {
        source: "iana"
      },
      "application/trig": {
        source: "iana",
        extensions: ["trig"]
      },
      "application/ttml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["ttml"]
      },
      "application/tve-trigger": {
        source: "iana"
      },
      "application/tzif": {
        source: "iana"
      },
      "application/tzif-leap": {
        source: "iana"
      },
      "application/ubjson": {
        compressible: false,
        extensions: ["ubj"]
      },
      "application/ulpfec": {
        source: "iana"
      },
      "application/urc-grpsheet+xml": {
        source: "iana",
        compressible: true
      },
      "application/urc-ressheet+xml": {
        source: "iana",
        compressible: true,
        extensions: ["rsheet"]
      },
      "application/urc-targetdesc+xml": {
        source: "iana",
        compressible: true,
        extensions: ["td"]
      },
      "application/urc-uisocketdesc+xml": {
        source: "iana",
        compressible: true
      },
      "application/vcard+json": {
        source: "iana",
        compressible: true
      },
      "application/vcard+xml": {
        source: "iana",
        compressible: true
      },
      "application/vemmi": {
        source: "iana"
      },
      "application/vividence.scriptfile": {
        source: "apache"
      },
      "application/vnd.1000minds.decision-model+xml": {
        source: "iana",
        compressible: true,
        extensions: ["1km"]
      },
      "application/vnd.3gpp-prose+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp-prose-pc3ch+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp-v2x-local-service-information": {
        source: "iana"
      },
      "application/vnd.3gpp.5gnas": {
        source: "iana"
      },
      "application/vnd.3gpp.access-transfer-events+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.bsf+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.gmop+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.gtpc": {
        source: "iana"
      },
      "application/vnd.3gpp.interworking-data": {
        source: "iana"
      },
      "application/vnd.3gpp.lpp": {
        source: "iana"
      },
      "application/vnd.3gpp.mc-signalling-ear": {
        source: "iana"
      },
      "application/vnd.3gpp.mcdata-affiliation-command+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcdata-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcdata-payload": {
        source: "iana"
      },
      "application/vnd.3gpp.mcdata-service-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcdata-signalling": {
        source: "iana"
      },
      "application/vnd.3gpp.mcdata-ue-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcdata-user-profile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-affiliation-command+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-floor-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-location-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-mbms-usage-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-service-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-signed+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-ue-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-ue-init-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcptt-user-profile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-affiliation-command+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-affiliation-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-location-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-mbms-usage-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-service-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-transmission-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-ue-config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mcvideo-user-profile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.mid-call+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.ngap": {
        source: "iana"
      },
      "application/vnd.3gpp.pfcp": {
        source: "iana"
      },
      "application/vnd.3gpp.pic-bw-large": {
        source: "iana",
        extensions: ["plb"]
      },
      "application/vnd.3gpp.pic-bw-small": {
        source: "iana",
        extensions: ["psb"]
      },
      "application/vnd.3gpp.pic-bw-var": {
        source: "iana",
        extensions: ["pvb"]
      },
      "application/vnd.3gpp.s1ap": {
        source: "iana"
      },
      "application/vnd.3gpp.sms": {
        source: "iana"
      },
      "application/vnd.3gpp.sms+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.srvcc-ext+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.srvcc-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.state-and-event-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp.ussd+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp2.bcmcsinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.3gpp2.sms": {
        source: "iana"
      },
      "application/vnd.3gpp2.tcap": {
        source: "iana",
        extensions: ["tcap"]
      },
      "application/vnd.3lightssoftware.imagescal": {
        source: "iana"
      },
      "application/vnd.3m.post-it-notes": {
        source: "iana",
        extensions: ["pwn"]
      },
      "application/vnd.accpac.simply.aso": {
        source: "iana",
        extensions: ["aso"]
      },
      "application/vnd.accpac.simply.imp": {
        source: "iana",
        extensions: ["imp"]
      },
      "application/vnd.acucobol": {
        source: "iana",
        extensions: ["acu"]
      },
      "application/vnd.acucorp": {
        source: "iana",
        extensions: ["atc", "acutc"]
      },
      "application/vnd.adobe.air-application-installer-package+zip": {
        source: "apache",
        compressible: false,
        extensions: ["air"]
      },
      "application/vnd.adobe.flash.movie": {
        source: "iana"
      },
      "application/vnd.adobe.formscentral.fcdt": {
        source: "iana",
        extensions: ["fcdt"]
      },
      "application/vnd.adobe.fxp": {
        source: "iana",
        extensions: ["fxp", "fxpl"]
      },
      "application/vnd.adobe.partial-upload": {
        source: "iana"
      },
      "application/vnd.adobe.xdp+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xdp"]
      },
      "application/vnd.adobe.xfdf": {
        source: "iana",
        extensions: ["xfdf"]
      },
      "application/vnd.aether.imp": {
        source: "iana"
      },
      "application/vnd.afpc.afplinedata": {
        source: "iana"
      },
      "application/vnd.afpc.afplinedata-pagedef": {
        source: "iana"
      },
      "application/vnd.afpc.cmoca-cmresource": {
        source: "iana"
      },
      "application/vnd.afpc.foca-charset": {
        source: "iana"
      },
      "application/vnd.afpc.foca-codedfont": {
        source: "iana"
      },
      "application/vnd.afpc.foca-codepage": {
        source: "iana"
      },
      "application/vnd.afpc.modca": {
        source: "iana"
      },
      "application/vnd.afpc.modca-cmtable": {
        source: "iana"
      },
      "application/vnd.afpc.modca-formdef": {
        source: "iana"
      },
      "application/vnd.afpc.modca-mediummap": {
        source: "iana"
      },
      "application/vnd.afpc.modca-objectcontainer": {
        source: "iana"
      },
      "application/vnd.afpc.modca-overlay": {
        source: "iana"
      },
      "application/vnd.afpc.modca-pagesegment": {
        source: "iana"
      },
      "application/vnd.age": {
        source: "iana",
        extensions: ["age"]
      },
      "application/vnd.ah-barcode": {
        source: "iana"
      },
      "application/vnd.ahead.space": {
        source: "iana",
        extensions: ["ahead"]
      },
      "application/vnd.airzip.filesecure.azf": {
        source: "iana",
        extensions: ["azf"]
      },
      "application/vnd.airzip.filesecure.azs": {
        source: "iana",
        extensions: ["azs"]
      },
      "application/vnd.amadeus+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.amazon.ebook": {
        source: "apache",
        extensions: ["azw"]
      },
      "application/vnd.amazon.mobi8-ebook": {
        source: "iana"
      },
      "application/vnd.americandynamics.acc": {
        source: "iana",
        extensions: ["acc"]
      },
      "application/vnd.amiga.ami": {
        source: "iana",
        extensions: ["ami"]
      },
      "application/vnd.amundsen.maze+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.android.ota": {
        source: "iana"
      },
      "application/vnd.android.package-archive": {
        source: "apache",
        compressible: false,
        extensions: ["apk"]
      },
      "application/vnd.anki": {
        source: "iana"
      },
      "application/vnd.anser-web-certificate-issue-initiation": {
        source: "iana",
        extensions: ["cii"]
      },
      "application/vnd.anser-web-funds-transfer-initiation": {
        source: "apache",
        extensions: ["fti"]
      },
      "application/vnd.antix.game-component": {
        source: "iana",
        extensions: ["atx"]
      },
      "application/vnd.apache.arrow.file": {
        source: "iana"
      },
      "application/vnd.apache.arrow.stream": {
        source: "iana"
      },
      "application/vnd.apache.thrift.binary": {
        source: "iana"
      },
      "application/vnd.apache.thrift.compact": {
        source: "iana"
      },
      "application/vnd.apache.thrift.json": {
        source: "iana"
      },
      "application/vnd.api+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.aplextor.warrp+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.apothekende.reservation+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.apple.installer+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mpkg"]
      },
      "application/vnd.apple.keynote": {
        source: "iana",
        extensions: ["key"]
      },
      "application/vnd.apple.mpegurl": {
        source: "iana",
        extensions: ["m3u8"]
      },
      "application/vnd.apple.numbers": {
        source: "iana",
        extensions: ["numbers"]
      },
      "application/vnd.apple.pages": {
        source: "iana",
        extensions: ["pages"]
      },
      "application/vnd.apple.pkpass": {
        compressible: false,
        extensions: ["pkpass"]
      },
      "application/vnd.arastra.swi": {
        source: "iana"
      },
      "application/vnd.aristanetworks.swi": {
        source: "iana",
        extensions: ["swi"]
      },
      "application/vnd.artisan+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.artsquare": {
        source: "iana"
      },
      "application/vnd.astraea-software.iota": {
        source: "iana",
        extensions: ["iota"]
      },
      "application/vnd.audiograph": {
        source: "iana",
        extensions: ["aep"]
      },
      "application/vnd.autopackage": {
        source: "iana"
      },
      "application/vnd.avalon+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.avistar+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.balsamiq.bmml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["bmml"]
      },
      "application/vnd.balsamiq.bmpr": {
        source: "iana"
      },
      "application/vnd.banana-accounting": {
        source: "iana"
      },
      "application/vnd.bbf.usp.error": {
        source: "iana"
      },
      "application/vnd.bbf.usp.msg": {
        source: "iana"
      },
      "application/vnd.bbf.usp.msg+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.bekitzur-stech+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.bint.med-content": {
        source: "iana"
      },
      "application/vnd.biopax.rdf+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.blink-idb-value-wrapper": {
        source: "iana"
      },
      "application/vnd.blueice.multipass": {
        source: "iana",
        extensions: ["mpm"]
      },
      "application/vnd.bluetooth.ep.oob": {
        source: "iana"
      },
      "application/vnd.bluetooth.le.oob": {
        source: "iana"
      },
      "application/vnd.bmi": {
        source: "iana",
        extensions: ["bmi"]
      },
      "application/vnd.bpf": {
        source: "iana"
      },
      "application/vnd.bpf3": {
        source: "iana"
      },
      "application/vnd.businessobjects": {
        source: "iana",
        extensions: ["rep"]
      },
      "application/vnd.byu.uapi+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cab-jscript": {
        source: "iana"
      },
      "application/vnd.canon-cpdl": {
        source: "iana"
      },
      "application/vnd.canon-lips": {
        source: "iana"
      },
      "application/vnd.capasystems-pg+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cendio.thinlinc.clientconf": {
        source: "iana"
      },
      "application/vnd.century-systems.tcp_stream": {
        source: "iana"
      },
      "application/vnd.chemdraw+xml": {
        source: "iana",
        compressible: true,
        extensions: ["cdxml"]
      },
      "application/vnd.chess-pgn": {
        source: "iana"
      },
      "application/vnd.chipnuts.karaoke-mmd": {
        source: "iana",
        extensions: ["mmd"]
      },
      "application/vnd.ciedi": {
        source: "iana"
      },
      "application/vnd.cinderella": {
        source: "iana",
        extensions: ["cdy"]
      },
      "application/vnd.cirpack.isdn-ext": {
        source: "iana"
      },
      "application/vnd.citationstyles.style+xml": {
        source: "iana",
        compressible: true,
        extensions: ["csl"]
      },
      "application/vnd.claymore": {
        source: "iana",
        extensions: ["cla"]
      },
      "application/vnd.cloanto.rp9": {
        source: "iana",
        extensions: ["rp9"]
      },
      "application/vnd.clonk.c4group": {
        source: "iana",
        extensions: ["c4g", "c4d", "c4f", "c4p", "c4u"]
      },
      "application/vnd.cluetrust.cartomobile-config": {
        source: "iana",
        extensions: ["c11amc"]
      },
      "application/vnd.cluetrust.cartomobile-config-pkg": {
        source: "iana",
        extensions: ["c11amz"]
      },
      "application/vnd.coffeescript": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.document": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.document-template": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.presentation": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.presentation-template": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.spreadsheet": {
        source: "iana"
      },
      "application/vnd.collabio.xodocuments.spreadsheet-template": {
        source: "iana"
      },
      "application/vnd.collection+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.collection.doc+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.collection.next+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.comicbook+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.comicbook-rar": {
        source: "iana"
      },
      "application/vnd.commerce-battelle": {
        source: "iana"
      },
      "application/vnd.commonspace": {
        source: "iana",
        extensions: ["csp"]
      },
      "application/vnd.contact.cmsg": {
        source: "iana",
        extensions: ["cdbcmsg"]
      },
      "application/vnd.coreos.ignition+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cosmocaller": {
        source: "iana",
        extensions: ["cmc"]
      },
      "application/vnd.crick.clicker": {
        source: "iana",
        extensions: ["clkx"]
      },
      "application/vnd.crick.clicker.keyboard": {
        source: "iana",
        extensions: ["clkk"]
      },
      "application/vnd.crick.clicker.palette": {
        source: "iana",
        extensions: ["clkp"]
      },
      "application/vnd.crick.clicker.template": {
        source: "iana",
        extensions: ["clkt"]
      },
      "application/vnd.crick.clicker.wordbank": {
        source: "iana",
        extensions: ["clkw"]
      },
      "application/vnd.criticaltools.wbs+xml": {
        source: "iana",
        compressible: true,
        extensions: ["wbs"]
      },
      "application/vnd.cryptii.pipe+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.crypto-shade-file": {
        source: "iana"
      },
      "application/vnd.cryptomator.encrypted": {
        source: "iana"
      },
      "application/vnd.cryptomator.vault": {
        source: "iana"
      },
      "application/vnd.ctc-posml": {
        source: "iana",
        extensions: ["pml"]
      },
      "application/vnd.ctct.ws+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cups-pdf": {
        source: "iana"
      },
      "application/vnd.cups-postscript": {
        source: "iana"
      },
      "application/vnd.cups-ppd": {
        source: "iana",
        extensions: ["ppd"]
      },
      "application/vnd.cups-raster": {
        source: "iana"
      },
      "application/vnd.cups-raw": {
        source: "iana"
      },
      "application/vnd.curl": {
        source: "iana"
      },
      "application/vnd.curl.car": {
        source: "apache",
        extensions: ["car"]
      },
      "application/vnd.curl.pcurl": {
        source: "apache",
        extensions: ["pcurl"]
      },
      "application/vnd.cyan.dean.root+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cybank": {
        source: "iana"
      },
      "application/vnd.cyclonedx+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.cyclonedx+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.d2l.coursepackage1p0+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.d3m-dataset": {
        source: "iana"
      },
      "application/vnd.d3m-problem": {
        source: "iana"
      },
      "application/vnd.dart": {
        source: "iana",
        compressible: true,
        extensions: ["dart"]
      },
      "application/vnd.data-vision.rdz": {
        source: "iana",
        extensions: ["rdz"]
      },
      "application/vnd.datapackage+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dataresource+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dbf": {
        source: "iana",
        extensions: ["dbf"]
      },
      "application/vnd.debian.binary-package": {
        source: "iana"
      },
      "application/vnd.dece.data": {
        source: "iana",
        extensions: ["uvf", "uvvf", "uvd", "uvvd"]
      },
      "application/vnd.dece.ttml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["uvt", "uvvt"]
      },
      "application/vnd.dece.unspecified": {
        source: "iana",
        extensions: ["uvx", "uvvx"]
      },
      "application/vnd.dece.zip": {
        source: "iana",
        extensions: ["uvz", "uvvz"]
      },
      "application/vnd.denovo.fcselayout-link": {
        source: "iana",
        extensions: ["fe_launch"]
      },
      "application/vnd.desmume.movie": {
        source: "iana"
      },
      "application/vnd.dir-bi.plate-dl-nosuffix": {
        source: "iana"
      },
      "application/vnd.dm.delegation+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dna": {
        source: "iana",
        extensions: ["dna"]
      },
      "application/vnd.document+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dolby.mlp": {
        source: "apache",
        extensions: ["mlp"]
      },
      "application/vnd.dolby.mobile.1": {
        source: "iana"
      },
      "application/vnd.dolby.mobile.2": {
        source: "iana"
      },
      "application/vnd.doremir.scorecloud-binary-document": {
        source: "iana"
      },
      "application/vnd.dpgraph": {
        source: "iana",
        extensions: ["dpg"]
      },
      "application/vnd.dreamfactory": {
        source: "iana",
        extensions: ["dfac"]
      },
      "application/vnd.drive+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ds-keypoint": {
        source: "apache",
        extensions: ["kpxx"]
      },
      "application/vnd.dtg.local": {
        source: "iana"
      },
      "application/vnd.dtg.local.flash": {
        source: "iana"
      },
      "application/vnd.dtg.local.html": {
        source: "iana"
      },
      "application/vnd.dvb.ait": {
        source: "iana",
        extensions: ["ait"]
      },
      "application/vnd.dvb.dvbisl+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.dvbj": {
        source: "iana"
      },
      "application/vnd.dvb.esgcontainer": {
        source: "iana"
      },
      "application/vnd.dvb.ipdcdftnotifaccess": {
        source: "iana"
      },
      "application/vnd.dvb.ipdcesgaccess": {
        source: "iana"
      },
      "application/vnd.dvb.ipdcesgaccess2": {
        source: "iana"
      },
      "application/vnd.dvb.ipdcesgpdd": {
        source: "iana"
      },
      "application/vnd.dvb.ipdcroaming": {
        source: "iana"
      },
      "application/vnd.dvb.iptv.alfec-base": {
        source: "iana"
      },
      "application/vnd.dvb.iptv.alfec-enhancement": {
        source: "iana"
      },
      "application/vnd.dvb.notif-aggregate-root+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-container+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-generic+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-ia-msglist+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-ia-registration-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-ia-registration-response+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.notif-init+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.dvb.pfr": {
        source: "iana"
      },
      "application/vnd.dvb.service": {
        source: "iana",
        extensions: ["svc"]
      },
      "application/vnd.dxr": {
        source: "iana"
      },
      "application/vnd.dynageo": {
        source: "iana",
        extensions: ["geo"]
      },
      "application/vnd.dzr": {
        source: "iana"
      },
      "application/vnd.easykaraoke.cdgdownload": {
        source: "iana"
      },
      "application/vnd.ecdis-update": {
        source: "iana"
      },
      "application/vnd.ecip.rlp": {
        source: "iana"
      },
      "application/vnd.eclipse.ditto+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ecowin.chart": {
        source: "iana",
        extensions: ["mag"]
      },
      "application/vnd.ecowin.filerequest": {
        source: "iana"
      },
      "application/vnd.ecowin.fileupdate": {
        source: "iana"
      },
      "application/vnd.ecowin.series": {
        source: "iana"
      },
      "application/vnd.ecowin.seriesrequest": {
        source: "iana"
      },
      "application/vnd.ecowin.seriesupdate": {
        source: "iana"
      },
      "application/vnd.efi.img": {
        source: "iana"
      },
      "application/vnd.efi.iso": {
        source: "iana"
      },
      "application/vnd.emclient.accessrequest+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.enliven": {
        source: "iana",
        extensions: ["nml"]
      },
      "application/vnd.enphase.envoy": {
        source: "iana"
      },
      "application/vnd.eprints.data+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.epson.esf": {
        source: "iana",
        extensions: ["esf"]
      },
      "application/vnd.epson.msf": {
        source: "iana",
        extensions: ["msf"]
      },
      "application/vnd.epson.quickanime": {
        source: "iana",
        extensions: ["qam"]
      },
      "application/vnd.epson.salt": {
        source: "iana",
        extensions: ["slt"]
      },
      "application/vnd.epson.ssf": {
        source: "iana",
        extensions: ["ssf"]
      },
      "application/vnd.ericsson.quickcall": {
        source: "iana"
      },
      "application/vnd.espass-espass+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.eszigno3+xml": {
        source: "iana",
        compressible: true,
        extensions: ["es3", "et3"]
      },
      "application/vnd.etsi.aoc+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.asic-e+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.etsi.asic-s+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.etsi.cug+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvcommand+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvdiscovery+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvprofile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvsad-bc+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvsad-cod+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvsad-npvr+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvservice+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvsync+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.iptvueprofile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.mcid+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.mheg5": {
        source: "iana"
      },
      "application/vnd.etsi.overload-control-policy-dataset+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.pstn+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.sci+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.simservs+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.timestamp-token": {
        source: "iana"
      },
      "application/vnd.etsi.tsl+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.etsi.tsl.der": {
        source: "iana"
      },
      "application/vnd.eu.kasparian.car+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.eudora.data": {
        source: "iana"
      },
      "application/vnd.evolv.ecig.profile": {
        source: "iana"
      },
      "application/vnd.evolv.ecig.settings": {
        source: "iana"
      },
      "application/vnd.evolv.ecig.theme": {
        source: "iana"
      },
      "application/vnd.exstream-empower+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.exstream-package": {
        source: "iana"
      },
      "application/vnd.ezpix-album": {
        source: "iana",
        extensions: ["ez2"]
      },
      "application/vnd.ezpix-package": {
        source: "iana",
        extensions: ["ez3"]
      },
      "application/vnd.f-secure.mobile": {
        source: "iana"
      },
      "application/vnd.familysearch.gedcom+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.fastcopy-disk-image": {
        source: "iana"
      },
      "application/vnd.fdf": {
        source: "iana",
        extensions: ["fdf"]
      },
      "application/vnd.fdsn.mseed": {
        source: "iana",
        extensions: ["mseed"]
      },
      "application/vnd.fdsn.seed": {
        source: "iana",
        extensions: ["seed", "dataless"]
      },
      "application/vnd.ffsns": {
        source: "iana"
      },
      "application/vnd.ficlab.flb+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.filmit.zfc": {
        source: "iana"
      },
      "application/vnd.fints": {
        source: "iana"
      },
      "application/vnd.firemonkeys.cloudcell": {
        source: "iana"
      },
      "application/vnd.flographit": {
        source: "iana",
        extensions: ["gph"]
      },
      "application/vnd.fluxtime.clip": {
        source: "iana",
        extensions: ["ftc"]
      },
      "application/vnd.font-fontforge-sfd": {
        source: "iana"
      },
      "application/vnd.framemaker": {
        source: "iana",
        extensions: ["fm", "frame", "maker", "book"]
      },
      "application/vnd.frogans.fnc": {
        source: "iana",
        extensions: ["fnc"]
      },
      "application/vnd.frogans.ltf": {
        source: "iana",
        extensions: ["ltf"]
      },
      "application/vnd.fsc.weblaunch": {
        source: "iana",
        extensions: ["fsc"]
      },
      "application/vnd.fujifilm.fb.docuworks": {
        source: "iana"
      },
      "application/vnd.fujifilm.fb.docuworks.binder": {
        source: "iana"
      },
      "application/vnd.fujifilm.fb.docuworks.container": {
        source: "iana"
      },
      "application/vnd.fujifilm.fb.jfi+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.fujitsu.oasys": {
        source: "iana",
        extensions: ["oas"]
      },
      "application/vnd.fujitsu.oasys2": {
        source: "iana",
        extensions: ["oa2"]
      },
      "application/vnd.fujitsu.oasys3": {
        source: "iana",
        extensions: ["oa3"]
      },
      "application/vnd.fujitsu.oasysgp": {
        source: "iana",
        extensions: ["fg5"]
      },
      "application/vnd.fujitsu.oasysprs": {
        source: "iana",
        extensions: ["bh2"]
      },
      "application/vnd.fujixerox.art-ex": {
        source: "iana"
      },
      "application/vnd.fujixerox.art4": {
        source: "iana"
      },
      "application/vnd.fujixerox.ddd": {
        source: "iana",
        extensions: ["ddd"]
      },
      "application/vnd.fujixerox.docuworks": {
        source: "iana",
        extensions: ["xdw"]
      },
      "application/vnd.fujixerox.docuworks.binder": {
        source: "iana",
        extensions: ["xbd"]
      },
      "application/vnd.fujixerox.docuworks.container": {
        source: "iana"
      },
      "application/vnd.fujixerox.hbpl": {
        source: "iana"
      },
      "application/vnd.fut-misnet": {
        source: "iana"
      },
      "application/vnd.futoin+cbor": {
        source: "iana"
      },
      "application/vnd.futoin+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.fuzzysheet": {
        source: "iana",
        extensions: ["fzs"]
      },
      "application/vnd.genomatix.tuxedo": {
        source: "iana",
        extensions: ["txd"]
      },
      "application/vnd.gentics.grd+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.geo+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.geocube+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.geogebra.file": {
        source: "iana",
        extensions: ["ggb"]
      },
      "application/vnd.geogebra.slides": {
        source: "iana"
      },
      "application/vnd.geogebra.tool": {
        source: "iana",
        extensions: ["ggt"]
      },
      "application/vnd.geometry-explorer": {
        source: "iana",
        extensions: ["gex", "gre"]
      },
      "application/vnd.geonext": {
        source: "iana",
        extensions: ["gxt"]
      },
      "application/vnd.geoplan": {
        source: "iana",
        extensions: ["g2w"]
      },
      "application/vnd.geospace": {
        source: "iana",
        extensions: ["g3w"]
      },
      "application/vnd.gerber": {
        source: "iana"
      },
      "application/vnd.globalplatform.card-content-mgt": {
        source: "iana"
      },
      "application/vnd.globalplatform.card-content-mgt-response": {
        source: "iana"
      },
      "application/vnd.gmx": {
        source: "iana",
        extensions: ["gmx"]
      },
      "application/vnd.google-apps.document": {
        compressible: false,
        extensions: ["gdoc"]
      },
      "application/vnd.google-apps.presentation": {
        compressible: false,
        extensions: ["gslides"]
      },
      "application/vnd.google-apps.spreadsheet": {
        compressible: false,
        extensions: ["gsheet"]
      },
      "application/vnd.google-earth.kml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["kml"]
      },
      "application/vnd.google-earth.kmz": {
        source: "iana",
        compressible: false,
        extensions: ["kmz"]
      },
      "application/vnd.gov.sk.e-form+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.gov.sk.e-form+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.gov.sk.xmldatacontainer+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.grafeq": {
        source: "iana",
        extensions: ["gqf", "gqs"]
      },
      "application/vnd.gridmp": {
        source: "iana"
      },
      "application/vnd.groove-account": {
        source: "iana",
        extensions: ["gac"]
      },
      "application/vnd.groove-help": {
        source: "iana",
        extensions: ["ghf"]
      },
      "application/vnd.groove-identity-message": {
        source: "iana",
        extensions: ["gim"]
      },
      "application/vnd.groove-injector": {
        source: "iana",
        extensions: ["grv"]
      },
      "application/vnd.groove-tool-message": {
        source: "iana",
        extensions: ["gtm"]
      },
      "application/vnd.groove-tool-template": {
        source: "iana",
        extensions: ["tpl"]
      },
      "application/vnd.groove-vcard": {
        source: "iana",
        extensions: ["vcg"]
      },
      "application/vnd.hal+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hal+xml": {
        source: "iana",
        compressible: true,
        extensions: ["hal"]
      },
      "application/vnd.handheld-entertainment+xml": {
        source: "iana",
        compressible: true,
        extensions: ["zmm"]
      },
      "application/vnd.hbci": {
        source: "iana",
        extensions: ["hbci"]
      },
      "application/vnd.hc+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hcl-bireports": {
        source: "iana"
      },
      "application/vnd.hdt": {
        source: "iana"
      },
      "application/vnd.heroku+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hhe.lesson-player": {
        source: "iana",
        extensions: ["les"]
      },
      "application/vnd.hl7cda+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.hl7v2+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.hp-hpgl": {
        source: "iana",
        extensions: ["hpgl"]
      },
      "application/vnd.hp-hpid": {
        source: "iana",
        extensions: ["hpid"]
      },
      "application/vnd.hp-hps": {
        source: "iana",
        extensions: ["hps"]
      },
      "application/vnd.hp-jlyt": {
        source: "iana",
        extensions: ["jlt"]
      },
      "application/vnd.hp-pcl": {
        source: "iana",
        extensions: ["pcl"]
      },
      "application/vnd.hp-pclxl": {
        source: "iana",
        extensions: ["pclxl"]
      },
      "application/vnd.httphone": {
        source: "iana"
      },
      "application/vnd.hydrostatix.sof-data": {
        source: "iana",
        extensions: ["sfd-hdstx"]
      },
      "application/vnd.hyper+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hyper-item+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hyperdrive+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.hzn-3d-crossword": {
        source: "iana"
      },
      "application/vnd.ibm.afplinedata": {
        source: "iana"
      },
      "application/vnd.ibm.electronic-media": {
        source: "iana"
      },
      "application/vnd.ibm.minipay": {
        source: "iana",
        extensions: ["mpy"]
      },
      "application/vnd.ibm.modcap": {
        source: "iana",
        extensions: ["afp", "listafp", "list3820"]
      },
      "application/vnd.ibm.rights-management": {
        source: "iana",
        extensions: ["irm"]
      },
      "application/vnd.ibm.secure-container": {
        source: "iana",
        extensions: ["sc"]
      },
      "application/vnd.iccprofile": {
        source: "iana",
        extensions: ["icc", "icm"]
      },
      "application/vnd.ieee.1905": {
        source: "iana"
      },
      "application/vnd.igloader": {
        source: "iana",
        extensions: ["igl"]
      },
      "application/vnd.imagemeter.folder+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.imagemeter.image+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.immervision-ivp": {
        source: "iana",
        extensions: ["ivp"]
      },
      "application/vnd.immervision-ivu": {
        source: "iana",
        extensions: ["ivu"]
      },
      "application/vnd.ims.imsccv1p1": {
        source: "iana"
      },
      "application/vnd.ims.imsccv1p2": {
        source: "iana"
      },
      "application/vnd.ims.imsccv1p3": {
        source: "iana"
      },
      "application/vnd.ims.lis.v2.result+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ims.lti.v2.toolconsumerprofile+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ims.lti.v2.toolproxy+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ims.lti.v2.toolproxy.id+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ims.lti.v2.toolsettings+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ims.lti.v2.toolsettings.simple+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.informedcontrol.rms+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.informix-visionary": {
        source: "iana"
      },
      "application/vnd.infotech.project": {
        source: "iana"
      },
      "application/vnd.infotech.project+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.innopath.wamp.notification": {
        source: "iana"
      },
      "application/vnd.insors.igm": {
        source: "iana",
        extensions: ["igm"]
      },
      "application/vnd.intercon.formnet": {
        source: "iana",
        extensions: ["xpw", "xpx"]
      },
      "application/vnd.intergeo": {
        source: "iana",
        extensions: ["i2g"]
      },
      "application/vnd.intertrust.digibox": {
        source: "iana"
      },
      "application/vnd.intertrust.nncp": {
        source: "iana"
      },
      "application/vnd.intu.qbo": {
        source: "iana",
        extensions: ["qbo"]
      },
      "application/vnd.intu.qfx": {
        source: "iana",
        extensions: ["qfx"]
      },
      "application/vnd.iptc.g2.catalogitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.conceptitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.knowledgeitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.newsitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.newsmessage+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.packageitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.iptc.g2.planningitem+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ipunplugged.rcprofile": {
        source: "iana",
        extensions: ["rcprofile"]
      },
      "application/vnd.irepository.package+xml": {
        source: "iana",
        compressible: true,
        extensions: ["irp"]
      },
      "application/vnd.is-xpr": {
        source: "iana",
        extensions: ["xpr"]
      },
      "application/vnd.isac.fcs": {
        source: "iana",
        extensions: ["fcs"]
      },
      "application/vnd.iso11783-10+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.jam": {
        source: "iana",
        extensions: ["jam"]
      },
      "application/vnd.japannet-directory-service": {
        source: "iana"
      },
      "application/vnd.japannet-jpnstore-wakeup": {
        source: "iana"
      },
      "application/vnd.japannet-payment-wakeup": {
        source: "iana"
      },
      "application/vnd.japannet-registration": {
        source: "iana"
      },
      "application/vnd.japannet-registration-wakeup": {
        source: "iana"
      },
      "application/vnd.japannet-setstore-wakeup": {
        source: "iana"
      },
      "application/vnd.japannet-verification": {
        source: "iana"
      },
      "application/vnd.japannet-verification-wakeup": {
        source: "iana"
      },
      "application/vnd.jcp.javame.midlet-rms": {
        source: "iana",
        extensions: ["rms"]
      },
      "application/vnd.jisp": {
        source: "iana",
        extensions: ["jisp"]
      },
      "application/vnd.joost.joda-archive": {
        source: "iana",
        extensions: ["joda"]
      },
      "application/vnd.jsk.isdn-ngn": {
        source: "iana"
      },
      "application/vnd.kahootz": {
        source: "iana",
        extensions: ["ktz", "ktr"]
      },
      "application/vnd.kde.karbon": {
        source: "iana",
        extensions: ["karbon"]
      },
      "application/vnd.kde.kchart": {
        source: "iana",
        extensions: ["chrt"]
      },
      "application/vnd.kde.kformula": {
        source: "iana",
        extensions: ["kfo"]
      },
      "application/vnd.kde.kivio": {
        source: "iana",
        extensions: ["flw"]
      },
      "application/vnd.kde.kontour": {
        source: "iana",
        extensions: ["kon"]
      },
      "application/vnd.kde.kpresenter": {
        source: "iana",
        extensions: ["kpr", "kpt"]
      },
      "application/vnd.kde.kspread": {
        source: "iana",
        extensions: ["ksp"]
      },
      "application/vnd.kde.kword": {
        source: "iana",
        extensions: ["kwd", "kwt"]
      },
      "application/vnd.kenameaapp": {
        source: "iana",
        extensions: ["htke"]
      },
      "application/vnd.kidspiration": {
        source: "iana",
        extensions: ["kia"]
      },
      "application/vnd.kinar": {
        source: "iana",
        extensions: ["kne", "knp"]
      },
      "application/vnd.koan": {
        source: "iana",
        extensions: ["skp", "skd", "skt", "skm"]
      },
      "application/vnd.kodak-descriptor": {
        source: "iana",
        extensions: ["sse"]
      },
      "application/vnd.las": {
        source: "iana"
      },
      "application/vnd.las.las+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.las.las+xml": {
        source: "iana",
        compressible: true,
        extensions: ["lasxml"]
      },
      "application/vnd.laszip": {
        source: "iana"
      },
      "application/vnd.leap+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.liberty-request+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.llamagraphics.life-balance.desktop": {
        source: "iana",
        extensions: ["lbd"]
      },
      "application/vnd.llamagraphics.life-balance.exchange+xml": {
        source: "iana",
        compressible: true,
        extensions: ["lbe"]
      },
      "application/vnd.logipipe.circuit+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.loom": {
        source: "iana"
      },
      "application/vnd.lotus-1-2-3": {
        source: "iana",
        extensions: ["123"]
      },
      "application/vnd.lotus-approach": {
        source: "iana",
        extensions: ["apr"]
      },
      "application/vnd.lotus-freelance": {
        source: "iana",
        extensions: ["pre"]
      },
      "application/vnd.lotus-notes": {
        source: "iana",
        extensions: ["nsf"]
      },
      "application/vnd.lotus-organizer": {
        source: "iana",
        extensions: ["org"]
      },
      "application/vnd.lotus-screencam": {
        source: "iana",
        extensions: ["scm"]
      },
      "application/vnd.lotus-wordpro": {
        source: "iana",
        extensions: ["lwp"]
      },
      "application/vnd.macports.portpkg": {
        source: "iana",
        extensions: ["portpkg"]
      },
      "application/vnd.mapbox-vector-tile": {
        source: "iana",
        extensions: ["mvt"]
      },
      "application/vnd.marlin.drm.actiontoken+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.marlin.drm.conftoken+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.marlin.drm.license+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.marlin.drm.mdcf": {
        source: "iana"
      },
      "application/vnd.mason+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.maxar.archive.3tz+zip": {
        source: "iana",
        compressible: false
      },
      "application/vnd.maxmind.maxmind-db": {
        source: "iana"
      },
      "application/vnd.mcd": {
        source: "iana",
        extensions: ["mcd"]
      },
      "application/vnd.medcalcdata": {
        source: "iana",
        extensions: ["mc1"]
      },
      "application/vnd.mediastation.cdkey": {
        source: "iana",
        extensions: ["cdkey"]
      },
      "application/vnd.meridian-slingshot": {
        source: "iana"
      },
      "application/vnd.mfer": {
        source: "iana",
        extensions: ["mwf"]
      },
      "application/vnd.mfmp": {
        source: "iana",
        extensions: ["mfm"]
      },
      "application/vnd.micro+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.micrografx.flo": {
        source: "iana",
        extensions: ["flo"]
      },
      "application/vnd.micrografx.igx": {
        source: "iana",
        extensions: ["igx"]
      },
      "application/vnd.microsoft.portable-executable": {
        source: "iana"
      },
      "application/vnd.microsoft.windows.thumbnail-cache": {
        source: "iana"
      },
      "application/vnd.miele+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.mif": {
        source: "iana",
        extensions: ["mif"]
      },
      "application/vnd.minisoft-hp3000-save": {
        source: "iana"
      },
      "application/vnd.mitsubishi.misty-guard.trustweb": {
        source: "iana"
      },
      "application/vnd.mobius.daf": {
        source: "iana",
        extensions: ["daf"]
      },
      "application/vnd.mobius.dis": {
        source: "iana",
        extensions: ["dis"]
      },
      "application/vnd.mobius.mbk": {
        source: "iana",
        extensions: ["mbk"]
      },
      "application/vnd.mobius.mqy": {
        source: "iana",
        extensions: ["mqy"]
      },
      "application/vnd.mobius.msl": {
        source: "iana",
        extensions: ["msl"]
      },
      "application/vnd.mobius.plc": {
        source: "iana",
        extensions: ["plc"]
      },
      "application/vnd.mobius.txf": {
        source: "iana",
        extensions: ["txf"]
      },
      "application/vnd.mophun.application": {
        source: "iana",
        extensions: ["mpn"]
      },
      "application/vnd.mophun.certificate": {
        source: "iana",
        extensions: ["mpc"]
      },
      "application/vnd.motorola.flexsuite": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.adsi": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.fis": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.gotap": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.kmr": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.ttc": {
        source: "iana"
      },
      "application/vnd.motorola.flexsuite.wem": {
        source: "iana"
      },
      "application/vnd.motorola.iprm": {
        source: "iana"
      },
      "application/vnd.mozilla.xul+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xul"]
      },
      "application/vnd.ms-3mfdocument": {
        source: "iana"
      },
      "application/vnd.ms-artgalry": {
        source: "iana",
        extensions: ["cil"]
      },
      "application/vnd.ms-asf": {
        source: "iana"
      },
      "application/vnd.ms-cab-compressed": {
        source: "iana",
        extensions: ["cab"]
      },
      "application/vnd.ms-color.iccprofile": {
        source: "apache"
      },
      "application/vnd.ms-excel": {
        source: "iana",
        compressible: false,
        extensions: ["xls", "xlm", "xla", "xlc", "xlt", "xlw"]
      },
      "application/vnd.ms-excel.addin.macroenabled.12": {
        source: "iana",
        extensions: ["xlam"]
      },
      "application/vnd.ms-excel.sheet.binary.macroenabled.12": {
        source: "iana",
        extensions: ["xlsb"]
      },
      "application/vnd.ms-excel.sheet.macroenabled.12": {
        source: "iana",
        extensions: ["xlsm"]
      },
      "application/vnd.ms-excel.template.macroenabled.12": {
        source: "iana",
        extensions: ["xltm"]
      },
      "application/vnd.ms-fontobject": {
        source: "iana",
        compressible: true,
        extensions: ["eot"]
      },
      "application/vnd.ms-htmlhelp": {
        source: "iana",
        extensions: ["chm"]
      },
      "application/vnd.ms-ims": {
        source: "iana",
        extensions: ["ims"]
      },
      "application/vnd.ms-lrm": {
        source: "iana",
        extensions: ["lrm"]
      },
      "application/vnd.ms-office.activex+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ms-officetheme": {
        source: "iana",
        extensions: ["thmx"]
      },
      "application/vnd.ms-opentype": {
        source: "apache",
        compressible: true
      },
      "application/vnd.ms-outlook": {
        compressible: false,
        extensions: ["msg"]
      },
      "application/vnd.ms-package.obfuscated-opentype": {
        source: "apache"
      },
      "application/vnd.ms-pki.seccat": {
        source: "apache",
        extensions: ["cat"]
      },
      "application/vnd.ms-pki.stl": {
        source: "apache",
        extensions: ["stl"]
      },
      "application/vnd.ms-playready.initiator+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ms-powerpoint": {
        source: "iana",
        compressible: false,
        extensions: ["ppt", "pps", "pot"]
      },
      "application/vnd.ms-powerpoint.addin.macroenabled.12": {
        source: "iana",
        extensions: ["ppam"]
      },
      "application/vnd.ms-powerpoint.presentation.macroenabled.12": {
        source: "iana",
        extensions: ["pptm"]
      },
      "application/vnd.ms-powerpoint.slide.macroenabled.12": {
        source: "iana",
        extensions: ["sldm"]
      },
      "application/vnd.ms-powerpoint.slideshow.macroenabled.12": {
        source: "iana",
        extensions: ["ppsm"]
      },
      "application/vnd.ms-powerpoint.template.macroenabled.12": {
        source: "iana",
        extensions: ["potm"]
      },
      "application/vnd.ms-printdevicecapabilities+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ms-printing.printticket+xml": {
        source: "apache",
        compressible: true
      },
      "application/vnd.ms-printschematicket+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ms-project": {
        source: "iana",
        extensions: ["mpp", "mpt"]
      },
      "application/vnd.ms-tnef": {
        source: "iana"
      },
      "application/vnd.ms-windows.devicepairing": {
        source: "iana"
      },
      "application/vnd.ms-windows.nwprinting.oob": {
        source: "iana"
      },
      "application/vnd.ms-windows.printerpairing": {
        source: "iana"
      },
      "application/vnd.ms-windows.wsd.oob": {
        source: "iana"
      },
      "application/vnd.ms-wmdrm.lic-chlg-req": {
        source: "iana"
      },
      "application/vnd.ms-wmdrm.lic-resp": {
        source: "iana"
      },
      "application/vnd.ms-wmdrm.meter-chlg-req": {
        source: "iana"
      },
      "application/vnd.ms-wmdrm.meter-resp": {
        source: "iana"
      },
      "application/vnd.ms-word.document.macroenabled.12": {
        source: "iana",
        extensions: ["docm"]
      },
      "application/vnd.ms-word.template.macroenabled.12": {
        source: "iana",
        extensions: ["dotm"]
      },
      "application/vnd.ms-works": {
        source: "iana",
        extensions: ["wps", "wks", "wcm", "wdb"]
      },
      "application/vnd.ms-wpl": {
        source: "iana",
        extensions: ["wpl"]
      },
      "application/vnd.ms-xpsdocument": {
        source: "iana",
        compressible: false,
        extensions: ["xps"]
      },
      "application/vnd.msa-disk-image": {
        source: "iana"
      },
      "application/vnd.mseq": {
        source: "iana",
        extensions: ["mseq"]
      },
      "application/vnd.msign": {
        source: "iana"
      },
      "application/vnd.multiad.creator": {
        source: "iana"
      },
      "application/vnd.multiad.creator.cif": {
        source: "iana"
      },
      "application/vnd.music-niff": {
        source: "iana"
      },
      "application/vnd.musician": {
        source: "iana",
        extensions: ["mus"]
      },
      "application/vnd.muvee.style": {
        source: "iana",
        extensions: ["msty"]
      },
      "application/vnd.mynfc": {
        source: "iana",
        extensions: ["taglet"]
      },
      "application/vnd.nacamar.ybrid+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.ncd.control": {
        source: "iana"
      },
      "application/vnd.ncd.reference": {
        source: "iana"
      },
      "application/vnd.nearst.inv+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nebumind.line": {
        source: "iana"
      },
      "application/vnd.nervana": {
        source: "iana"
      },
      "application/vnd.netfpx": {
        source: "iana"
      },
      "application/vnd.neurolanguage.nlu": {
        source: "iana",
        extensions: ["nlu"]
      },
      "application/vnd.nimn": {
        source: "iana"
      },
      "application/vnd.nintendo.nitro.rom": {
        source: "iana"
      },
      "application/vnd.nintendo.snes.rom": {
        source: "iana"
      },
      "application/vnd.nitf": {
        source: "iana",
        extensions: ["ntf", "nitf"]
      },
      "application/vnd.noblenet-directory": {
        source: "iana",
        extensions: ["nnd"]
      },
      "application/vnd.noblenet-sealer": {
        source: "iana",
        extensions: ["nns"]
      },
      "application/vnd.noblenet-web": {
        source: "iana",
        extensions: ["nnw"]
      },
      "application/vnd.nokia.catalogs": {
        source: "iana"
      },
      "application/vnd.nokia.conml+wbxml": {
        source: "iana"
      },
      "application/vnd.nokia.conml+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nokia.iptv.config+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nokia.isds-radio-presets": {
        source: "iana"
      },
      "application/vnd.nokia.landmark+wbxml": {
        source: "iana"
      },
      "application/vnd.nokia.landmark+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nokia.landmarkcollection+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nokia.n-gage.ac+xml": {
        source: "iana",
        compressible: true,
        extensions: ["ac"]
      },
      "application/vnd.nokia.n-gage.data": {
        source: "iana",
        extensions: ["ngdat"]
      },
      "application/vnd.nokia.n-gage.symbian.install": {
        source: "iana",
        extensions: ["n-gage"]
      },
      "application/vnd.nokia.ncd": {
        source: "iana"
      },
      "application/vnd.nokia.pcd+wbxml": {
        source: "iana"
      },
      "application/vnd.nokia.pcd+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.nokia.radio-preset": {
        source: "iana",
        extensions: ["rpst"]
      },
      "application/vnd.nokia.radio-presets": {
        source: "iana",
        extensions: ["rpss"]
      },
      "application/vnd.novadigm.edm": {
        source: "iana",
        extensions: ["edm"]
      },
      "application/vnd.novadigm.edx": {
        source: "iana",
        extensions: ["edx"]
      },
      "application/vnd.novadigm.ext": {
        source: "iana",
        extensions: ["ext"]
      },
      "application/vnd.ntt-local.content-share": {
        source: "iana"
      },
      "application/vnd.ntt-local.file-transfer": {
        source: "iana"
      },
      "application/vnd.ntt-local.ogw_remote-access": {
        source: "iana"
      },
      "application/vnd.ntt-local.sip-ta_remote": {
        source: "iana"
      },
      "application/vnd.ntt-local.sip-ta_tcp_stream": {
        source: "iana"
      },
      "application/vnd.oasis.opendocument.chart": {
        source: "iana",
        extensions: ["odc"]
      },
      "application/vnd.oasis.opendocument.chart-template": {
        source: "iana",
        extensions: ["otc"]
      },
      "application/vnd.oasis.opendocument.database": {
        source: "iana",
        extensions: ["odb"]
      },
      "application/vnd.oasis.opendocument.formula": {
        source: "iana",
        extensions: ["odf"]
      },
      "application/vnd.oasis.opendocument.formula-template": {
        source: "iana",
        extensions: ["odft"]
      },
      "application/vnd.oasis.opendocument.graphics": {
        source: "iana",
        compressible: false,
        extensions: ["odg"]
      },
      "application/vnd.oasis.opendocument.graphics-template": {
        source: "iana",
        extensions: ["otg"]
      },
      "application/vnd.oasis.opendocument.image": {
        source: "iana",
        extensions: ["odi"]
      },
      "application/vnd.oasis.opendocument.image-template": {
        source: "iana",
        extensions: ["oti"]
      },
      "application/vnd.oasis.opendocument.presentation": {
        source: "iana",
        compressible: false,
        extensions: ["odp"]
      },
      "application/vnd.oasis.opendocument.presentation-template": {
        source: "iana",
        extensions: ["otp"]
      },
      "application/vnd.oasis.opendocument.spreadsheet": {
        source: "iana",
        compressible: false,
        extensions: ["ods"]
      },
      "application/vnd.oasis.opendocument.spreadsheet-template": {
        source: "iana",
        extensions: ["ots"]
      },
      "application/vnd.oasis.opendocument.text": {
        source: "iana",
        compressible: false,
        extensions: ["odt"]
      },
      "application/vnd.oasis.opendocument.text-master": {
        source: "iana",
        extensions: ["odm"]
      },
      "application/vnd.oasis.opendocument.text-template": {
        source: "iana",
        extensions: ["ott"]
      },
      "application/vnd.oasis.opendocument.text-web": {
        source: "iana",
        extensions: ["oth"]
      },
      "application/vnd.obn": {
        source: "iana"
      },
      "application/vnd.ocf+cbor": {
        source: "iana"
      },
      "application/vnd.oci.image.manifest.v1+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oftn.l10n+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.contentaccessdownload+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.contentaccessstreaming+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.cspg-hexbinary": {
        source: "iana"
      },
      "application/vnd.oipf.dae.svg+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.dae.xhtml+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.mippvcontrolmessage+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.pae.gem": {
        source: "iana"
      },
      "application/vnd.oipf.spdiscovery+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.spdlist+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.ueprofile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oipf.userprofile+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.olpc-sugar": {
        source: "iana",
        extensions: ["xo"]
      },
      "application/vnd.oma-scws-config": {
        source: "iana"
      },
      "application/vnd.oma-scws-http-request": {
        source: "iana"
      },
      "application/vnd.oma-scws-http-response": {
        source: "iana"
      },
      "application/vnd.oma.bcast.associated-procedure-parameter+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.drm-trigger+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.imd+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.ltkm": {
        source: "iana"
      },
      "application/vnd.oma.bcast.notification+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.provisioningtrigger": {
        source: "iana"
      },
      "application/vnd.oma.bcast.sgboot": {
        source: "iana"
      },
      "application/vnd.oma.bcast.sgdd+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.sgdu": {
        source: "iana"
      },
      "application/vnd.oma.bcast.simple-symbol-container": {
        source: "iana"
      },
      "application/vnd.oma.bcast.smartcard-trigger+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.sprov+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.bcast.stkm": {
        source: "iana"
      },
      "application/vnd.oma.cab-address-book+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.cab-feature-handler+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.cab-pcc+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.cab-subs-invite+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.cab-user-prefs+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.dcd": {
        source: "iana"
      },
      "application/vnd.oma.dcdc": {
        source: "iana"
      },
      "application/vnd.oma.dd2+xml": {
        source: "iana",
        compressible: true,
        extensions: ["dd2"]
      },
      "application/vnd.oma.drm.risd+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.group-usage-list+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.lwm2m+cbor": {
        source: "iana"
      },
      "application/vnd.oma.lwm2m+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.lwm2m+tlv": {
        source: "iana"
      },
      "application/vnd.oma.pal+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.poc.detailed-progress-report+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.poc.final-report+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.poc.groups+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.poc.invocation-descriptor+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.poc.optimized-progress-report+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.push": {
        source: "iana"
      },
      "application/vnd.oma.scidm.messages+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oma.xcap-directory+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.omads-email+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.omads-file+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.omads-folder+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.omaloc-supl-init": {
        source: "iana"
      },
      "application/vnd.onepager": {
        source: "iana"
      },
      "application/vnd.onepagertamp": {
        source: "iana"
      },
      "application/vnd.onepagertamx": {
        source: "iana"
      },
      "application/vnd.onepagertat": {
        source: "iana"
      },
      "application/vnd.onepagertatp": {
        source: "iana"
      },
      "application/vnd.onepagertatx": {
        source: "iana"
      },
      "application/vnd.openblox.game+xml": {
        source: "iana",
        compressible: true,
        extensions: ["obgx"]
      },
      "application/vnd.openblox.game-binary": {
        source: "iana"
      },
      "application/vnd.openeye.oeb": {
        source: "iana"
      },
      "application/vnd.openofficeorg.extension": {
        source: "apache",
        extensions: ["oxt"]
      },
      "application/vnd.openstreetmap.data+xml": {
        source: "iana",
        compressible: true,
        extensions: ["osm"]
      },
      "application/vnd.opentimestamps.ots": {
        source: "iana"
      },
      "application/vnd.openxmlformats-officedocument.custom-properties+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.customxmlproperties+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawing+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.chart+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.chartshapes+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.diagramcolors+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.diagramdata+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.diagramlayout+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.drawingml.diagramstyle+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.extended-properties+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.commentauthors+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.comments+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.handoutmaster+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.notesmaster+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.notesslide+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
        source: "iana",
        compressible: false,
        extensions: ["pptx"]
      },
      "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.presprops+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slide": {
        source: "iana",
        extensions: ["sldx"]
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slide+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slidelayout+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slidemaster+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slideshow": {
        source: "iana",
        extensions: ["ppsx"]
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.slideupdateinfo+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.tablestyles+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.tags+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.template": {
        source: "iana",
        extensions: ["potx"]
      },
      "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.presentationml.viewprops+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.calcchain+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.connections+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.dialogsheet+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.externallink+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotcachedefinition+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotcacherecords+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.pivottable+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.querytable+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.revisionheaders+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.revisionlog+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedstrings+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
        source: "iana",
        compressible: false,
        extensions: ["xlsx"]
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetmetadata+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.tablesinglecells+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.template": {
        source: "iana",
        extensions: ["xltx"]
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.usernames+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.volatiledependencies+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.theme+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.themeoverride+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.vmldrawing": {
        source: "iana"
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
        source: "iana",
        compressible: false,
        extensions: ["docx"]
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.fonttable+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.template": {
        source: "iana",
        extensions: ["dotx"]
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.websettings+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-package.core-properties+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.openxmlformats-package.relationships+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oracle.resource+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.orange.indata": {
        source: "iana"
      },
      "application/vnd.osa.netdeploy": {
        source: "iana"
      },
      "application/vnd.osgeo.mapguide.package": {
        source: "iana",
        extensions: ["mgp"]
      },
      "application/vnd.osgi.bundle": {
        source: "iana"
      },
      "application/vnd.osgi.dp": {
        source: "iana",
        extensions: ["dp"]
      },
      "application/vnd.osgi.subsystem": {
        source: "iana",
        extensions: ["esa"]
      },
      "application/vnd.otps.ct-kip+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.oxli.countgraph": {
        source: "iana"
      },
      "application/vnd.pagerduty+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.palm": {
        source: "iana",
        extensions: ["pdb", "pqa", "oprc"]
      },
      "application/vnd.panoply": {
        source: "iana"
      },
      "application/vnd.paos.xml": {
        source: "iana"
      },
      "application/vnd.patentdive": {
        source: "iana"
      },
      "application/vnd.patientecommsdoc": {
        source: "iana"
      },
      "application/vnd.pawaafile": {
        source: "iana",
        extensions: ["paw"]
      },
      "application/vnd.pcos": {
        source: "iana"
      },
      "application/vnd.pg.format": {
        source: "iana",
        extensions: ["str"]
      },
      "application/vnd.pg.osasli": {
        source: "iana",
        extensions: ["ei6"]
      },
      "application/vnd.piaccess.application-licence": {
        source: "iana"
      },
      "application/vnd.picsel": {
        source: "iana",
        extensions: ["efif"]
      },
      "application/vnd.pmi.widget": {
        source: "iana",
        extensions: ["wg"]
      },
      "application/vnd.poc.group-advertisement+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.pocketlearn": {
        source: "iana",
        extensions: ["plf"]
      },
      "application/vnd.powerbuilder6": {
        source: "iana",
        extensions: ["pbd"]
      },
      "application/vnd.powerbuilder6-s": {
        source: "iana"
      },
      "application/vnd.powerbuilder7": {
        source: "iana"
      },
      "application/vnd.powerbuilder7-s": {
        source: "iana"
      },
      "application/vnd.powerbuilder75": {
        source: "iana"
      },
      "application/vnd.powerbuilder75-s": {
        source: "iana"
      },
      "application/vnd.preminet": {
        source: "iana"
      },
      "application/vnd.previewsystems.box": {
        source: "iana",
        extensions: ["box"]
      },
      "application/vnd.proteus.magazine": {
        source: "iana",
        extensions: ["mgz"]
      },
      "application/vnd.psfs": {
        source: "iana"
      },
      "application/vnd.publishare-delta-tree": {
        source: "iana",
        extensions: ["qps"]
      },
      "application/vnd.pvi.ptid1": {
        source: "iana",
        extensions: ["ptid"]
      },
      "application/vnd.pwg-multiplexed": {
        source: "iana"
      },
      "application/vnd.pwg-xhtml-print+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.qualcomm.brew-app-res": {
        source: "iana"
      },
      "application/vnd.quarantainenet": {
        source: "iana"
      },
      "application/vnd.quark.quarkxpress": {
        source: "iana",
        extensions: ["qxd", "qxt", "qwd", "qwt", "qxl", "qxb"]
      },
      "application/vnd.quobject-quoxdocument": {
        source: "iana"
      },
      "application/vnd.radisys.moml+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-audit+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-audit-conf+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-audit-conn+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-audit-dialog+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-audit-stream+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-conf+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-base+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-fax-detect+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-fax-sendrecv+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-group+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-speech+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.radisys.msml-dialog-transform+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.rainstor.data": {
        source: "iana"
      },
      "application/vnd.rapid": {
        source: "iana"
      },
      "application/vnd.rar": {
        source: "iana",
        extensions: ["rar"]
      },
      "application/vnd.realvnc.bed": {
        source: "iana",
        extensions: ["bed"]
      },
      "application/vnd.recordare.musicxml": {
        source: "iana",
        extensions: ["mxl"]
      },
      "application/vnd.recordare.musicxml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["musicxml"]
      },
      "application/vnd.renlearn.rlprint": {
        source: "iana"
      },
      "application/vnd.resilient.logic": {
        source: "iana"
      },
      "application/vnd.restful+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.rig.cryptonote": {
        source: "iana",
        extensions: ["cryptonote"]
      },
      "application/vnd.rim.cod": {
        source: "apache",
        extensions: ["cod"]
      },
      "application/vnd.rn-realmedia": {
        source: "apache",
        extensions: ["rm"]
      },
      "application/vnd.rn-realmedia-vbr": {
        source: "apache",
        extensions: ["rmvb"]
      },
      "application/vnd.route66.link66+xml": {
        source: "iana",
        compressible: true,
        extensions: ["link66"]
      },
      "application/vnd.rs-274x": {
        source: "iana"
      },
      "application/vnd.ruckus.download": {
        source: "iana"
      },
      "application/vnd.s3sms": {
        source: "iana"
      },
      "application/vnd.sailingtracker.track": {
        source: "iana",
        extensions: ["st"]
      },
      "application/vnd.sar": {
        source: "iana"
      },
      "application/vnd.sbm.cid": {
        source: "iana"
      },
      "application/vnd.sbm.mid2": {
        source: "iana"
      },
      "application/vnd.scribus": {
        source: "iana"
      },
      "application/vnd.sealed.3df": {
        source: "iana"
      },
      "application/vnd.sealed.csf": {
        source: "iana"
      },
      "application/vnd.sealed.doc": {
        source: "iana"
      },
      "application/vnd.sealed.eml": {
        source: "iana"
      },
      "application/vnd.sealed.mht": {
        source: "iana"
      },
      "application/vnd.sealed.net": {
        source: "iana"
      },
      "application/vnd.sealed.ppt": {
        source: "iana"
      },
      "application/vnd.sealed.tiff": {
        source: "iana"
      },
      "application/vnd.sealed.xls": {
        source: "iana"
      },
      "application/vnd.sealedmedia.softseal.html": {
        source: "iana"
      },
      "application/vnd.sealedmedia.softseal.pdf": {
        source: "iana"
      },
      "application/vnd.seemail": {
        source: "iana",
        extensions: ["see"]
      },
      "application/vnd.seis+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.sema": {
        source: "iana",
        extensions: ["sema"]
      },
      "application/vnd.semd": {
        source: "iana",
        extensions: ["semd"]
      },
      "application/vnd.semf": {
        source: "iana",
        extensions: ["semf"]
      },
      "application/vnd.shade-save-file": {
        source: "iana"
      },
      "application/vnd.shana.informed.formdata": {
        source: "iana",
        extensions: ["ifm"]
      },
      "application/vnd.shana.informed.formtemplate": {
        source: "iana",
        extensions: ["itp"]
      },
      "application/vnd.shana.informed.interchange": {
        source: "iana",
        extensions: ["iif"]
      },
      "application/vnd.shana.informed.package": {
        source: "iana",
        extensions: ["ipk"]
      },
      "application/vnd.shootproof+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.shopkick+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.shp": {
        source: "iana"
      },
      "application/vnd.shx": {
        source: "iana"
      },
      "application/vnd.sigrok.session": {
        source: "iana"
      },
      "application/vnd.simtech-mindmapper": {
        source: "iana",
        extensions: ["twd", "twds"]
      },
      "application/vnd.siren+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.smaf": {
        source: "iana",
        extensions: ["mmf"]
      },
      "application/vnd.smart.notebook": {
        source: "iana"
      },
      "application/vnd.smart.teacher": {
        source: "iana",
        extensions: ["teacher"]
      },
      "application/vnd.snesdev-page-table": {
        source: "iana"
      },
      "application/vnd.software602.filler.form+xml": {
        source: "iana",
        compressible: true,
        extensions: ["fo"]
      },
      "application/vnd.software602.filler.form-xml-zip": {
        source: "iana"
      },
      "application/vnd.solent.sdkm+xml": {
        source: "iana",
        compressible: true,
        extensions: ["sdkm", "sdkd"]
      },
      "application/vnd.spotfire.dxp": {
        source: "iana",
        extensions: ["dxp"]
      },
      "application/vnd.spotfire.sfs": {
        source: "iana",
        extensions: ["sfs"]
      },
      "application/vnd.sqlite3": {
        source: "iana"
      },
      "application/vnd.sss-cod": {
        source: "iana"
      },
      "application/vnd.sss-dtf": {
        source: "iana"
      },
      "application/vnd.sss-ntf": {
        source: "iana"
      },
      "application/vnd.stardivision.calc": {
        source: "apache",
        extensions: ["sdc"]
      },
      "application/vnd.stardivision.draw": {
        source: "apache",
        extensions: ["sda"]
      },
      "application/vnd.stardivision.impress": {
        source: "apache",
        extensions: ["sdd"]
      },
      "application/vnd.stardivision.math": {
        source: "apache",
        extensions: ["smf"]
      },
      "application/vnd.stardivision.writer": {
        source: "apache",
        extensions: ["sdw", "vor"]
      },
      "application/vnd.stardivision.writer-global": {
        source: "apache",
        extensions: ["sgl"]
      },
      "application/vnd.stepmania.package": {
        source: "iana",
        extensions: ["smzip"]
      },
      "application/vnd.stepmania.stepchart": {
        source: "iana",
        extensions: ["sm"]
      },
      "application/vnd.street-stream": {
        source: "iana"
      },
      "application/vnd.sun.wadl+xml": {
        source: "iana",
        compressible: true,
        extensions: ["wadl"]
      },
      "application/vnd.sun.xml.calc": {
        source: "apache",
        extensions: ["sxc"]
      },
      "application/vnd.sun.xml.calc.template": {
        source: "apache",
        extensions: ["stc"]
      },
      "application/vnd.sun.xml.draw": {
        source: "apache",
        extensions: ["sxd"]
      },
      "application/vnd.sun.xml.draw.template": {
        source: "apache",
        extensions: ["std"]
      },
      "application/vnd.sun.xml.impress": {
        source: "apache",
        extensions: ["sxi"]
      },
      "application/vnd.sun.xml.impress.template": {
        source: "apache",
        extensions: ["sti"]
      },
      "application/vnd.sun.xml.math": {
        source: "apache",
        extensions: ["sxm"]
      },
      "application/vnd.sun.xml.writer": {
        source: "apache",
        extensions: ["sxw"]
      },
      "application/vnd.sun.xml.writer.global": {
        source: "apache",
        extensions: ["sxg"]
      },
      "application/vnd.sun.xml.writer.template": {
        source: "apache",
        extensions: ["stw"]
      },
      "application/vnd.sus-calendar": {
        source: "iana",
        extensions: ["sus", "susp"]
      },
      "application/vnd.svd": {
        source: "iana",
        extensions: ["svd"]
      },
      "application/vnd.swiftview-ics": {
        source: "iana"
      },
      "application/vnd.sycle+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.syft+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.symbian.install": {
        source: "apache",
        extensions: ["sis", "sisx"]
      },
      "application/vnd.syncml+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["xsm"]
      },
      "application/vnd.syncml.dm+wbxml": {
        source: "iana",
        charset: "UTF-8",
        extensions: ["bdm"]
      },
      "application/vnd.syncml.dm+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["xdm"]
      },
      "application/vnd.syncml.dm.notification": {
        source: "iana"
      },
      "application/vnd.syncml.dmddf+wbxml": {
        source: "iana"
      },
      "application/vnd.syncml.dmddf+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["ddf"]
      },
      "application/vnd.syncml.dmtnds+wbxml": {
        source: "iana"
      },
      "application/vnd.syncml.dmtnds+xml": {
        source: "iana",
        charset: "UTF-8",
        compressible: true
      },
      "application/vnd.syncml.ds.notification": {
        source: "iana"
      },
      "application/vnd.tableschema+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.tao.intent-module-archive": {
        source: "iana",
        extensions: ["tao"]
      },
      "application/vnd.tcpdump.pcap": {
        source: "iana",
        extensions: ["pcap", "cap", "dmp"]
      },
      "application/vnd.think-cell.ppttc+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.tmd.mediaflex.api+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.tml": {
        source: "iana"
      },
      "application/vnd.tmobile-livetv": {
        source: "iana",
        extensions: ["tmo"]
      },
      "application/vnd.tri.onesource": {
        source: "iana"
      },
      "application/vnd.trid.tpt": {
        source: "iana",
        extensions: ["tpt"]
      },
      "application/vnd.triscape.mxs": {
        source: "iana",
        extensions: ["mxs"]
      },
      "application/vnd.trueapp": {
        source: "iana",
        extensions: ["tra"]
      },
      "application/vnd.truedoc": {
        source: "iana"
      },
      "application/vnd.ubisoft.webplayer": {
        source: "iana"
      },
      "application/vnd.ufdl": {
        source: "iana",
        extensions: ["ufd", "ufdl"]
      },
      "application/vnd.uiq.theme": {
        source: "iana",
        extensions: ["utz"]
      },
      "application/vnd.umajin": {
        source: "iana",
        extensions: ["umj"]
      },
      "application/vnd.unity": {
        source: "iana",
        extensions: ["unityweb"]
      },
      "application/vnd.uoml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["uoml"]
      },
      "application/vnd.uplanet.alert": {
        source: "iana"
      },
      "application/vnd.uplanet.alert-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.bearer-choice": {
        source: "iana"
      },
      "application/vnd.uplanet.bearer-choice-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.cacheop": {
        source: "iana"
      },
      "application/vnd.uplanet.cacheop-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.channel": {
        source: "iana"
      },
      "application/vnd.uplanet.channel-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.list": {
        source: "iana"
      },
      "application/vnd.uplanet.list-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.listcmd": {
        source: "iana"
      },
      "application/vnd.uplanet.listcmd-wbxml": {
        source: "iana"
      },
      "application/vnd.uplanet.signal": {
        source: "iana"
      },
      "application/vnd.uri-map": {
        source: "iana"
      },
      "application/vnd.valve.source.material": {
        source: "iana"
      },
      "application/vnd.vcx": {
        source: "iana",
        extensions: ["vcx"]
      },
      "application/vnd.vd-study": {
        source: "iana"
      },
      "application/vnd.vectorworks": {
        source: "iana"
      },
      "application/vnd.vel+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.verimatrix.vcas": {
        source: "iana"
      },
      "application/vnd.veritone.aion+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.veryant.thin": {
        source: "iana"
      },
      "application/vnd.ves.encrypted": {
        source: "iana"
      },
      "application/vnd.vidsoft.vidconference": {
        source: "iana"
      },
      "application/vnd.visio": {
        source: "iana",
        extensions: ["vsd", "vst", "vss", "vsw"]
      },
      "application/vnd.visionary": {
        source: "iana",
        extensions: ["vis"]
      },
      "application/vnd.vividence.scriptfile": {
        source: "iana"
      },
      "application/vnd.vsf": {
        source: "iana",
        extensions: ["vsf"]
      },
      "application/vnd.wap.sic": {
        source: "iana"
      },
      "application/vnd.wap.slc": {
        source: "iana"
      },
      "application/vnd.wap.wbxml": {
        source: "iana",
        charset: "UTF-8",
        extensions: ["wbxml"]
      },
      "application/vnd.wap.wmlc": {
        source: "iana",
        extensions: ["wmlc"]
      },
      "application/vnd.wap.wmlscriptc": {
        source: "iana",
        extensions: ["wmlsc"]
      },
      "application/vnd.webturbo": {
        source: "iana",
        extensions: ["wtb"]
      },
      "application/vnd.wfa.dpp": {
        source: "iana"
      },
      "application/vnd.wfa.p2p": {
        source: "iana"
      },
      "application/vnd.wfa.wsc": {
        source: "iana"
      },
      "application/vnd.windows.devicepairing": {
        source: "iana"
      },
      "application/vnd.wmc": {
        source: "iana"
      },
      "application/vnd.wmf.bootstrap": {
        source: "iana"
      },
      "application/vnd.wolfram.mathematica": {
        source: "iana"
      },
      "application/vnd.wolfram.mathematica.package": {
        source: "iana"
      },
      "application/vnd.wolfram.player": {
        source: "iana",
        extensions: ["nbp"]
      },
      "application/vnd.wordperfect": {
        source: "iana",
        extensions: ["wpd"]
      },
      "application/vnd.wqd": {
        source: "iana",
        extensions: ["wqd"]
      },
      "application/vnd.wrq-hp3000-labelled": {
        source: "iana"
      },
      "application/vnd.wt.stf": {
        source: "iana",
        extensions: ["stf"]
      },
      "application/vnd.wv.csp+wbxml": {
        source: "iana"
      },
      "application/vnd.wv.csp+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.wv.ssp+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.xacml+json": {
        source: "iana",
        compressible: true
      },
      "application/vnd.xara": {
        source: "iana",
        extensions: ["xar"]
      },
      "application/vnd.xfdl": {
        source: "iana",
        extensions: ["xfdl"]
      },
      "application/vnd.xfdl.webform": {
        source: "iana"
      },
      "application/vnd.xmi+xml": {
        source: "iana",
        compressible: true
      },
      "application/vnd.xmpie.cpkg": {
        source: "iana"
      },
      "application/vnd.xmpie.dpkg": {
        source: "iana"
      },
      "application/vnd.xmpie.plan": {
        source: "iana"
      },
      "application/vnd.xmpie.ppkg": {
        source: "iana"
      },
      "application/vnd.xmpie.xlim": {
        source: "iana"
      },
      "application/vnd.yamaha.hv-dic": {
        source: "iana",
        extensions: ["hvd"]
      },
      "application/vnd.yamaha.hv-script": {
        source: "iana",
        extensions: ["hvs"]
      },
      "application/vnd.yamaha.hv-voice": {
        source: "iana",
        extensions: ["hvp"]
      },
      "application/vnd.yamaha.openscoreformat": {
        source: "iana",
        extensions: ["osf"]
      },
      "application/vnd.yamaha.openscoreformat.osfpvg+xml": {
        source: "iana",
        compressible: true,
        extensions: ["osfpvg"]
      },
      "application/vnd.yamaha.remote-setup": {
        source: "iana"
      },
      "application/vnd.yamaha.smaf-audio": {
        source: "iana",
        extensions: ["saf"]
      },
      "application/vnd.yamaha.smaf-phrase": {
        source: "iana",
        extensions: ["spf"]
      },
      "application/vnd.yamaha.through-ngn": {
        source: "iana"
      },
      "application/vnd.yamaha.tunnel-udpencap": {
        source: "iana"
      },
      "application/vnd.yaoweme": {
        source: "iana"
      },
      "application/vnd.yellowriver-custom-menu": {
        source: "iana",
        extensions: ["cmp"]
      },
      "application/vnd.youtube.yt": {
        source: "iana"
      },
      "application/vnd.zul": {
        source: "iana",
        extensions: ["zir", "zirz"]
      },
      "application/vnd.zzazz.deck+xml": {
        source: "iana",
        compressible: true,
        extensions: ["zaz"]
      },
      "application/voicexml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["vxml"]
      },
      "application/voucher-cms+json": {
        source: "iana",
        compressible: true
      },
      "application/vq-rtcpxr": {
        source: "iana"
      },
      "application/wasm": {
        source: "iana",
        compressible: true,
        extensions: ["wasm"]
      },
      "application/watcherinfo+xml": {
        source: "iana",
        compressible: true,
        extensions: ["wif"]
      },
      "application/webpush-options+json": {
        source: "iana",
        compressible: true
      },
      "application/whoispp-query": {
        source: "iana"
      },
      "application/whoispp-response": {
        source: "iana"
      },
      "application/widget": {
        source: "iana",
        extensions: ["wgt"]
      },
      "application/winhlp": {
        source: "apache",
        extensions: ["hlp"]
      },
      "application/wita": {
        source: "iana"
      },
      "application/wordperfect5.1": {
        source: "iana"
      },
      "application/wsdl+xml": {
        source: "iana",
        compressible: true,
        extensions: ["wsdl"]
      },
      "application/wspolicy+xml": {
        source: "iana",
        compressible: true,
        extensions: ["wspolicy"]
      },
      "application/x-7z-compressed": {
        source: "apache",
        compressible: false,
        extensions: ["7z"]
      },
      "application/x-abiword": {
        source: "apache",
        extensions: ["abw"]
      },
      "application/x-ace-compressed": {
        source: "apache",
        extensions: ["ace"]
      },
      "application/x-amf": {
        source: "apache"
      },
      "application/x-apple-diskimage": {
        source: "apache",
        extensions: ["dmg"]
      },
      "application/x-arj": {
        compressible: false,
        extensions: ["arj"]
      },
      "application/x-authorware-bin": {
        source: "apache",
        extensions: ["aab", "x32", "u32", "vox"]
      },
      "application/x-authorware-map": {
        source: "apache",
        extensions: ["aam"]
      },
      "application/x-authorware-seg": {
        source: "apache",
        extensions: ["aas"]
      },
      "application/x-bcpio": {
        source: "apache",
        extensions: ["bcpio"]
      },
      "application/x-bdoc": {
        compressible: false,
        extensions: ["bdoc"]
      },
      "application/x-bittorrent": {
        source: "apache",
        extensions: ["torrent"]
      },
      "application/x-blorb": {
        source: "apache",
        extensions: ["blb", "blorb"]
      },
      "application/x-bzip": {
        source: "apache",
        compressible: false,
        extensions: ["bz"]
      },
      "application/x-bzip2": {
        source: "apache",
        compressible: false,
        extensions: ["bz2", "boz"]
      },
      "application/x-cbr": {
        source: "apache",
        extensions: ["cbr", "cba", "cbt", "cbz", "cb7"]
      },
      "application/x-cdlink": {
        source: "apache",
        extensions: ["vcd"]
      },
      "application/x-cfs-compressed": {
        source: "apache",
        extensions: ["cfs"]
      },
      "application/x-chat": {
        source: "apache",
        extensions: ["chat"]
      },
      "application/x-chess-pgn": {
        source: "apache",
        extensions: ["pgn"]
      },
      "application/x-chrome-extension": {
        extensions: ["crx"]
      },
      "application/x-cocoa": {
        source: "nginx",
        extensions: ["cco"]
      },
      "application/x-compress": {
        source: "apache"
      },
      "application/x-conference": {
        source: "apache",
        extensions: ["nsc"]
      },
      "application/x-cpio": {
        source: "apache",
        extensions: ["cpio"]
      },
      "application/x-csh": {
        source: "apache",
        extensions: ["csh"]
      },
      "application/x-deb": {
        compressible: false
      },
      "application/x-debian-package": {
        source: "apache",
        extensions: ["deb", "udeb"]
      },
      "application/x-dgc-compressed": {
        source: "apache",
        extensions: ["dgc"]
      },
      "application/x-director": {
        source: "apache",
        extensions: ["dir", "dcr", "dxr", "cst", "cct", "cxt", "w3d", "fgd", "swa"]
      },
      "application/x-doom": {
        source: "apache",
        extensions: ["wad"]
      },
      "application/x-dtbncx+xml": {
        source: "apache",
        compressible: true,
        extensions: ["ncx"]
      },
      "application/x-dtbook+xml": {
        source: "apache",
        compressible: true,
        extensions: ["dtb"]
      },
      "application/x-dtbresource+xml": {
        source: "apache",
        compressible: true,
        extensions: ["res"]
      },
      "application/x-dvi": {
        source: "apache",
        compressible: false,
        extensions: ["dvi"]
      },
      "application/x-envoy": {
        source: "apache",
        extensions: ["evy"]
      },
      "application/x-eva": {
        source: "apache",
        extensions: ["eva"]
      },
      "application/x-font-bdf": {
        source: "apache",
        extensions: ["bdf"]
      },
      "application/x-font-dos": {
        source: "apache"
      },
      "application/x-font-framemaker": {
        source: "apache"
      },
      "application/x-font-ghostscript": {
        source: "apache",
        extensions: ["gsf"]
      },
      "application/x-font-libgrx": {
        source: "apache"
      },
      "application/x-font-linux-psf": {
        source: "apache",
        extensions: ["psf"]
      },
      "application/x-font-pcf": {
        source: "apache",
        extensions: ["pcf"]
      },
      "application/x-font-snf": {
        source: "apache",
        extensions: ["snf"]
      },
      "application/x-font-speedo": {
        source: "apache"
      },
      "application/x-font-sunos-news": {
        source: "apache"
      },
      "application/x-font-type1": {
        source: "apache",
        extensions: ["pfa", "pfb", "pfm", "afm"]
      },
      "application/x-font-vfont": {
        source: "apache"
      },
      "application/x-freearc": {
        source: "apache",
        extensions: ["arc"]
      },
      "application/x-futuresplash": {
        source: "apache",
        extensions: ["spl"]
      },
      "application/x-gca-compressed": {
        source: "apache",
        extensions: ["gca"]
      },
      "application/x-glulx": {
        source: "apache",
        extensions: ["ulx"]
      },
      "application/x-gnumeric": {
        source: "apache",
        extensions: ["gnumeric"]
      },
      "application/x-gramps-xml": {
        source: "apache",
        extensions: ["gramps"]
      },
      "application/x-gtar": {
        source: "apache",
        extensions: ["gtar"]
      },
      "application/x-gzip": {
        source: "apache"
      },
      "application/x-hdf": {
        source: "apache",
        extensions: ["hdf"]
      },
      "application/x-httpd-php": {
        compressible: true,
        extensions: ["php"]
      },
      "application/x-install-instructions": {
        source: "apache",
        extensions: ["install"]
      },
      "application/x-iso9660-image": {
        source: "apache",
        extensions: ["iso"]
      },
      "application/x-iwork-keynote-sffkey": {
        extensions: ["key"]
      },
      "application/x-iwork-numbers-sffnumbers": {
        extensions: ["numbers"]
      },
      "application/x-iwork-pages-sffpages": {
        extensions: ["pages"]
      },
      "application/x-java-archive-diff": {
        source: "nginx",
        extensions: ["jardiff"]
      },
      "application/x-java-jnlp-file": {
        source: "apache",
        compressible: false,
        extensions: ["jnlp"]
      },
      "application/x-javascript": {
        compressible: true
      },
      "application/x-keepass2": {
        extensions: ["kdbx"]
      },
      "application/x-latex": {
        source: "apache",
        compressible: false,
        extensions: ["latex"]
      },
      "application/x-lua-bytecode": {
        extensions: ["luac"]
      },
      "application/x-lzh-compressed": {
        source: "apache",
        extensions: ["lzh", "lha"]
      },
      "application/x-makeself": {
        source: "nginx",
        extensions: ["run"]
      },
      "application/x-mie": {
        source: "apache",
        extensions: ["mie"]
      },
      "application/x-mobipocket-ebook": {
        source: "apache",
        extensions: ["prc", "mobi"]
      },
      "application/x-mpegurl": {
        compressible: false
      },
      "application/x-ms-application": {
        source: "apache",
        extensions: ["application"]
      },
      "application/x-ms-shortcut": {
        source: "apache",
        extensions: ["lnk"]
      },
      "application/x-ms-wmd": {
        source: "apache",
        extensions: ["wmd"]
      },
      "application/x-ms-wmz": {
        source: "apache",
        extensions: ["wmz"]
      },
      "application/x-ms-xbap": {
        source: "apache",
        extensions: ["xbap"]
      },
      "application/x-msaccess": {
        source: "apache",
        extensions: ["mdb"]
      },
      "application/x-msbinder": {
        source: "apache",
        extensions: ["obd"]
      },
      "application/x-mscardfile": {
        source: "apache",
        extensions: ["crd"]
      },
      "application/x-msclip": {
        source: "apache",
        extensions: ["clp"]
      },
      "application/x-msdos-program": {
        extensions: ["exe"]
      },
      "application/x-msdownload": {
        source: "apache",
        extensions: ["exe", "dll", "com", "bat", "msi"]
      },
      "application/x-msmediaview": {
        source: "apache",
        extensions: ["mvb", "m13", "m14"]
      },
      "application/x-msmetafile": {
        source: "apache",
        extensions: ["wmf", "wmz", "emf", "emz"]
      },
      "application/x-msmoney": {
        source: "apache",
        extensions: ["mny"]
      },
      "application/x-mspublisher": {
        source: "apache",
        extensions: ["pub"]
      },
      "application/x-msschedule": {
        source: "apache",
        extensions: ["scd"]
      },
      "application/x-msterminal": {
        source: "apache",
        extensions: ["trm"]
      },
      "application/x-mswrite": {
        source: "apache",
        extensions: ["wri"]
      },
      "application/x-netcdf": {
        source: "apache",
        extensions: ["nc", "cdf"]
      },
      "application/x-ns-proxy-autoconfig": {
        compressible: true,
        extensions: ["pac"]
      },
      "application/x-nzb": {
        source: "apache",
        extensions: ["nzb"]
      },
      "application/x-perl": {
        source: "nginx",
        extensions: ["pl", "pm"]
      },
      "application/x-pilot": {
        source: "nginx",
        extensions: ["prc", "pdb"]
      },
      "application/x-pkcs12": {
        source: "apache",
        compressible: false,
        extensions: ["p12", "pfx"]
      },
      "application/x-pkcs7-certificates": {
        source: "apache",
        extensions: ["p7b", "spc"]
      },
      "application/x-pkcs7-certreqresp": {
        source: "apache",
        extensions: ["p7r"]
      },
      "application/x-pki-message": {
        source: "iana"
      },
      "application/x-rar-compressed": {
        source: "apache",
        compressible: false,
        extensions: ["rar"]
      },
      "application/x-redhat-package-manager": {
        source: "nginx",
        extensions: ["rpm"]
      },
      "application/x-research-info-systems": {
        source: "apache",
        extensions: ["ris"]
      },
      "application/x-sea": {
        source: "nginx",
        extensions: ["sea"]
      },
      "application/x-sh": {
        source: "apache",
        compressible: true,
        extensions: ["sh"]
      },
      "application/x-shar": {
        source: "apache",
        extensions: ["shar"]
      },
      "application/x-shockwave-flash": {
        source: "apache",
        compressible: false,
        extensions: ["swf"]
      },
      "application/x-silverlight-app": {
        source: "apache",
        extensions: ["xap"]
      },
      "application/x-sql": {
        source: "apache",
        extensions: ["sql"]
      },
      "application/x-stuffit": {
        source: "apache",
        compressible: false,
        extensions: ["sit"]
      },
      "application/x-stuffitx": {
        source: "apache",
        extensions: ["sitx"]
      },
      "application/x-subrip": {
        source: "apache",
        extensions: ["srt"]
      },
      "application/x-sv4cpio": {
        source: "apache",
        extensions: ["sv4cpio"]
      },
      "application/x-sv4crc": {
        source: "apache",
        extensions: ["sv4crc"]
      },
      "application/x-t3vm-image": {
        source: "apache",
        extensions: ["t3"]
      },
      "application/x-tads": {
        source: "apache",
        extensions: ["gam"]
      },
      "application/x-tar": {
        source: "apache",
        compressible: true,
        extensions: ["tar"]
      },
      "application/x-tcl": {
        source: "apache",
        extensions: ["tcl", "tk"]
      },
      "application/x-tex": {
        source: "apache",
        extensions: ["tex"]
      },
      "application/x-tex-tfm": {
        source: "apache",
        extensions: ["tfm"]
      },
      "application/x-texinfo": {
        source: "apache",
        extensions: ["texinfo", "texi"]
      },
      "application/x-tgif": {
        source: "apache",
        extensions: ["obj"]
      },
      "application/x-ustar": {
        source: "apache",
        extensions: ["ustar"]
      },
      "application/x-virtualbox-hdd": {
        compressible: true,
        extensions: ["hdd"]
      },
      "application/x-virtualbox-ova": {
        compressible: true,
        extensions: ["ova"]
      },
      "application/x-virtualbox-ovf": {
        compressible: true,
        extensions: ["ovf"]
      },
      "application/x-virtualbox-vbox": {
        compressible: true,
        extensions: ["vbox"]
      },
      "application/x-virtualbox-vbox-extpack": {
        compressible: false,
        extensions: ["vbox-extpack"]
      },
      "application/x-virtualbox-vdi": {
        compressible: true,
        extensions: ["vdi"]
      },
      "application/x-virtualbox-vhd": {
        compressible: true,
        extensions: ["vhd"]
      },
      "application/x-virtualbox-vmdk": {
        compressible: true,
        extensions: ["vmdk"]
      },
      "application/x-wais-source": {
        source: "apache",
        extensions: ["src"]
      },
      "application/x-web-app-manifest+json": {
        compressible: true,
        extensions: ["webapp"]
      },
      "application/x-www-form-urlencoded": {
        source: "iana",
        compressible: true
      },
      "application/x-x509-ca-cert": {
        source: "iana",
        extensions: ["der", "crt", "pem"]
      },
      "application/x-x509-ca-ra-cert": {
        source: "iana"
      },
      "application/x-x509-next-ca-cert": {
        source: "iana"
      },
      "application/x-xfig": {
        source: "apache",
        extensions: ["fig"]
      },
      "application/x-xliff+xml": {
        source: "apache",
        compressible: true,
        extensions: ["xlf"]
      },
      "application/x-xpinstall": {
        source: "apache",
        compressible: false,
        extensions: ["xpi"]
      },
      "application/x-xz": {
        source: "apache",
        extensions: ["xz"]
      },
      "application/x-zmachine": {
        source: "apache",
        extensions: ["z1", "z2", "z3", "z4", "z5", "z6", "z7", "z8"]
      },
      "application/x400-bp": {
        source: "iana"
      },
      "application/xacml+xml": {
        source: "iana",
        compressible: true
      },
      "application/xaml+xml": {
        source: "apache",
        compressible: true,
        extensions: ["xaml"]
      },
      "application/xcap-att+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xav"]
      },
      "application/xcap-caps+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xca"]
      },
      "application/xcap-diff+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xdf"]
      },
      "application/xcap-el+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xel"]
      },
      "application/xcap-error+xml": {
        source: "iana",
        compressible: true
      },
      "application/xcap-ns+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xns"]
      },
      "application/xcon-conference-info+xml": {
        source: "iana",
        compressible: true
      },
      "application/xcon-conference-info-diff+xml": {
        source: "iana",
        compressible: true
      },
      "application/xenc+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xenc"]
      },
      "application/xhtml+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xhtml", "xht"]
      },
      "application/xhtml-voice+xml": {
        source: "apache",
        compressible: true
      },
      "application/xliff+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xlf"]
      },
      "application/xml": {
        source: "iana",
        compressible: true,
        extensions: ["xml", "xsl", "xsd", "rng"]
      },
      "application/xml-dtd": {
        source: "iana",
        compressible: true,
        extensions: ["dtd"]
      },
      "application/xml-external-parsed-entity": {
        source: "iana"
      },
      "application/xml-patch+xml": {
        source: "iana",
        compressible: true
      },
      "application/xmpp+xml": {
        source: "iana",
        compressible: true
      },
      "application/xop+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xop"]
      },
      "application/xproc+xml": {
        source: "apache",
        compressible: true,
        extensions: ["xpl"]
      },
      "application/xslt+xml": {
        source: "iana",
        compressible: true,
        extensions: ["xsl", "xslt"]
      },
      "application/xspf+xml": {
        source: "apache",
        compressible: true,
        extensions: ["xspf"]
      },
      "application/xv+xml": {
        source: "iana",
        compressible: true,
        extensions: ["mxml", "xhvml", "xvml", "xvm"]
      },
      "application/yang": {
        source: "iana",
        extensions: ["yang"]
      },
      "application/yang-data+json": {
        source: "iana",
        compressible: true
      },
      "application/yang-data+xml": {
        source: "iana",
        compressible: true
      },
      "application/yang-patch+json": {
        source: "iana",
        compressible: true
      },
      "application/yang-patch+xml": {
        source: "iana",
        compressible: true
      },
      "application/yin+xml": {
        source: "iana",
        compressible: true,
        extensions: ["yin"]
      },
      "application/zip": {
        source: "iana",
        compressible: false,
        extensions: ["zip"]
      },
      "application/zlib": {
        source: "iana"
      },
      "application/zstd": {
        source: "iana"
      },
      "audio/1d-interleaved-parityfec": {
        source: "iana"
      },
      "audio/32kadpcm": {
        source: "iana"
      },
      "audio/3gpp": {
        source: "iana",
        compressible: false,
        extensions: ["3gpp"]
      },
      "audio/3gpp2": {
        source: "iana"
      },
      "audio/aac": {
        source: "iana"
      },
      "audio/ac3": {
        source: "iana"
      },
      "audio/adpcm": {
        source: "apache",
        extensions: ["adp"]
      },
      "audio/amr": {
        source: "iana",
        extensions: ["amr"]
      },
      "audio/amr-wb": {
        source: "iana"
      },
      "audio/amr-wb+": {
        source: "iana"
      },
      "audio/aptx": {
        source: "iana"
      },
      "audio/asc": {
        source: "iana"
      },
      "audio/atrac-advanced-lossless": {
        source: "iana"
      },
      "audio/atrac-x": {
        source: "iana"
      },
      "audio/atrac3": {
        source: "iana"
      },
      "audio/basic": {
        source: "iana",
        compressible: false,
        extensions: ["au", "snd"]
      },
      "audio/bv16": {
        source: "iana"
      },
      "audio/bv32": {
        source: "iana"
      },
      "audio/clearmode": {
        source: "iana"
      },
      "audio/cn": {
        source: "iana"
      },
      "audio/dat12": {
        source: "iana"
      },
      "audio/dls": {
        source: "iana"
      },
      "audio/dsr-es201108": {
        source: "iana"
      },
      "audio/dsr-es202050": {
        source: "iana"
      },
      "audio/dsr-es202211": {
        source: "iana"
      },
      "audio/dsr-es202212": {
        source: "iana"
      },
      "audio/dv": {
        source: "iana"
      },
      "audio/dvi4": {
        source: "iana"
      },
      "audio/eac3": {
        source: "iana"
      },
      "audio/encaprtp": {
        source: "iana"
      },
      "audio/evrc": {
        source: "iana"
      },
      "audio/evrc-qcp": {
        source: "iana"
      },
      "audio/evrc0": {
        source: "iana"
      },
      "audio/evrc1": {
        source: "iana"
      },
      "audio/evrcb": {
        source: "iana"
      },
      "audio/evrcb0": {
        source: "iana"
      },
      "audio/evrcb1": {
        source: "iana"
      },
      "audio/evrcnw": {
        source: "iana"
      },
      "audio/evrcnw0": {
        source: "iana"
      },
      "audio/evrcnw1": {
        source: "iana"
      },
      "audio/evrcwb": {
        source: "iana"
      },
      "audio/evrcwb0": {
        source: "iana"
      },
      "audio/evrcwb1": {
        source: "iana"
      },
      "audio/evs": {
        source: "iana"
      },
      "audio/flexfec": {
        source: "iana"
      },
      "audio/fwdred": {
        source: "iana"
      },
      "audio/g711-0": {
        source: "iana"
      },
      "audio/g719": {
        source: "iana"
      },
      "audio/g722": {
        source: "iana"
      },
      "audio/g7221": {
        source: "iana"
      },
      "audio/g723": {
        source: "iana"
      },
      "audio/g726-16": {
        source: "iana"
      },
      "audio/g726-24": {
        source: "iana"
      },
      "audio/g726-32": {
        source: "iana"
      },
      "audio/g726-40": {
        source: "iana"
      },
      "audio/g728": {
        source: "iana"
      },
      "audio/g729": {
        source: "iana"
      },
      "audio/g7291": {
        source: "iana"
      },
      "audio/g729d": {
        source: "iana"
      },
      "audio/g729e": {
        source: "iana"
      },
      "audio/gsm": {
        source: "iana"
      },
      "audio/gsm-efr": {
        source: "iana"
      },
      "audio/gsm-hr-08": {
        source: "iana"
      },
      "audio/ilbc": {
        source: "iana"
      },
      "audio/ip-mr_v2.5": {
        source: "iana"
      },
      "audio/isac": {
        source: "apache"
      },
      "audio/l16": {
        source: "iana"
      },
      "audio/l20": {
        source: "iana"
      },
      "audio/l24": {
        source: "iana",
        compressible: false
      },
      "audio/l8": {
        source: "iana"
      },
      "audio/lpc": {
        source: "iana"
      },
      "audio/melp": {
        source: "iana"
      },
      "audio/melp1200": {
        source: "iana"
      },
      "audio/melp2400": {
        source: "iana"
      },
      "audio/melp600": {
        source: "iana"
      },
      "audio/mhas": {
        source: "iana"
      },
      "audio/midi": {
        source: "apache",
        extensions: ["mid", "midi", "kar", "rmi"]
      },
      "audio/mobile-xmf": {
        source: "iana",
        extensions: ["mxmf"]
      },
      "audio/mp3": {
        compressible: false,
        extensions: ["mp3"]
      },
      "audio/mp4": {
        source: "iana",
        compressible: false,
        extensions: ["m4a", "mp4a"]
      },
      "audio/mp4a-latm": {
        source: "iana"
      },
      "audio/mpa": {
        source: "iana"
      },
      "audio/mpa-robust": {
        source: "iana"
      },
      "audio/mpeg": {
        source: "iana",
        compressible: false,
        extensions: ["mpga", "mp2", "mp2a", "mp3", "m2a", "m3a"]
      },
      "audio/mpeg4-generic": {
        source: "iana"
      },
      "audio/musepack": {
        source: "apache"
      },
      "audio/ogg": {
        source: "iana",
        compressible: false,
        extensions: ["oga", "ogg", "spx", "opus"]
      },
      "audio/opus": {
        source: "iana"
      },
      "audio/parityfec": {
        source: "iana"
      },
      "audio/pcma": {
        source: "iana"
      },
      "audio/pcma-wb": {
        source: "iana"
      },
      "audio/pcmu": {
        source: "iana"
      },
      "audio/pcmu-wb": {
        source: "iana"
      },
      "audio/prs.sid": {
        source: "iana"
      },
      "audio/qcelp": {
        source: "iana"
      },
      "audio/raptorfec": {
        source: "iana"
      },
      "audio/red": {
        source: "iana"
      },
      "audio/rtp-enc-aescm128": {
        source: "iana"
      },
      "audio/rtp-midi": {
        source: "iana"
      },
      "audio/rtploopback": {
        source: "iana"
      },
      "audio/rtx": {
        source: "iana"
      },
      "audio/s3m": {
        source: "apache",
        extensions: ["s3m"]
      },
      "audio/scip": {
        source: "iana"
      },
      "audio/silk": {
        source: "apache",
        extensions: ["sil"]
      },
      "audio/smv": {
        source: "iana"
      },
      "audio/smv-qcp": {
        source: "iana"
      },
      "audio/smv0": {
        source: "iana"
      },
      "audio/sofa": {
        source: "iana"
      },
      "audio/sp-midi": {
        source: "iana"
      },
      "audio/speex": {
        source: "iana"
      },
      "audio/t140c": {
        source: "iana"
      },
      "audio/t38": {
        source: "iana"
      },
      "audio/telephone-event": {
        source: "iana"
      },
      "audio/tetra_acelp": {
        source: "iana"
      },
      "audio/tetra_acelp_bb": {
        source: "iana"
      },
      "audio/tone": {
        source: "iana"
      },
      "audio/tsvcis": {
        source: "iana"
      },
      "audio/uemclip": {
        source: "iana"
      },
      "audio/ulpfec": {
        source: "iana"
      },
      "audio/usac": {
        source: "iana"
      },
      "audio/vdvi": {
        source: "iana"
      },
      "audio/vmr-wb": {
        source: "iana"
      },
      "audio/vnd.3gpp.iufp": {
        source: "iana"
      },
      "audio/vnd.4sb": {
        source: "iana"
      },
      "audio/vnd.audiokoz": {
        source: "iana"
      },
      "audio/vnd.celp": {
        source: "iana"
      },
      "audio/vnd.cisco.nse": {
        source: "iana"
      },
      "audio/vnd.cmles.radio-events": {
        source: "iana"
      },
      "audio/vnd.cns.anp1": {
        source: "iana"
      },
      "audio/vnd.cns.inf1": {
        source: "iana"
      },
      "audio/vnd.dece.audio": {
        source: "iana",
        extensions: ["uva", "uvva"]
      },
      "audio/vnd.digital-winds": {
        source: "iana",
        extensions: ["eol"]
      },
      "audio/vnd.dlna.adts": {
        source: "iana"
      },
      "audio/vnd.dolby.heaac.1": {
        source: "iana"
      },
      "audio/vnd.dolby.heaac.2": {
        source: "iana"
      },
      "audio/vnd.dolby.mlp": {
        source: "iana"
      },
      "audio/vnd.dolby.mps": {
        source: "iana"
      },
      "audio/vnd.dolby.pl2": {
        source: "iana"
      },
      "audio/vnd.dolby.pl2x": {
        source: "iana"
      },
      "audio/vnd.dolby.pl2z": {
        source: "iana"
      },
      "audio/vnd.dolby.pulse.1": {
        source: "iana"
      },
      "audio/vnd.dra": {
        source: "iana",
        extensions: ["dra"]
      },
      "audio/vnd.dts": {
        source: "iana",
        extensions: ["dts"]
      },
      "audio/vnd.dts.hd": {
        source: "iana",
        extensions: ["dtshd"]
      },
      "audio/vnd.dts.uhd": {
        source: "iana"
      },
      "audio/vnd.dvb.file": {
        source: "iana"
      },
      "audio/vnd.everad.plj": {
        source: "iana"
      },
      "audio/vnd.hns.audio": {
        source: "iana"
      },
      "audio/vnd.lucent.voice": {
        source: "iana",
        extensions: ["lvp"]
      },
      "audio/vnd.ms-playready.media.pya": {
        source: "iana",
        extensions: ["pya"]
      },
      "audio/vnd.nokia.mobile-xmf": {
        source: "iana"
      },
      "audio/vnd.nortel.vbk": {
        source: "iana"
      },
      "audio/vnd.nuera.ecelp4800": {
        source: "iana",
        extensions: ["ecelp4800"]
      },
      "audio/vnd.nuera.ecelp7470": {
        source: "iana",
        extensions: ["ecelp7470"]
      },
      "audio/vnd.nuera.ecelp9600": {
        source: "iana",
        extensions: ["ecelp9600"]
      },
      "audio/vnd.octel.sbc": {
        source: "iana"
      },
      "audio/vnd.presonus.multitrack": {
        source: "iana"
      },
      "audio/vnd.qcelp": {
        source: "iana"
      },
      "audio/vnd.rhetorex.32kadpcm": {
        source: "iana"
      },
      "audio/vnd.rip": {
        source: "iana",
        extensions: ["rip"]
      },
      "audio/vnd.rn-realaudio": {
        compressible: false
      },
      "audio/vnd.sealedmedia.softseal.mpeg": {
        source: "iana"
      },
      "audio/vnd.vmx.cvsd": {
        source: "iana"
      },
      "audio/vnd.wave": {
        compressible: false
      },
      "audio/vorbis": {
        source: "iana",
        compressible: false
      },
      "audio/vorbis-config": {
        source: "iana"
      },
      "audio/wav": {
        compressible: false,
        extensions: ["wav"]
      },
      "audio/wave": {
        compressible: false,
        extensions: ["wav"]
      },
      "audio/webm": {
        source: "apache",
        compressible: false,
        extensions: ["weba"]
      },
      "audio/x-aac": {
        source: "apache",
        compressible: false,
        extensions: ["aac"]
      },
      "audio/x-aiff": {
        source: "apache",
        extensions: ["aif", "aiff", "aifc"]
      },
      "audio/x-caf": {
        source: "apache",
        compressible: false,
        extensions: ["caf"]
      },
      "audio/x-flac": {
        source: "apache",
        extensions: ["flac"]
      },
      "audio/x-m4a": {
        source: "nginx",
        extensions: ["m4a"]
      },
      "audio/x-matroska": {
        source: "apache",
        extensions: ["mka"]
      },
      "audio/x-mpegurl": {
        source: "apache",
        extensions: ["m3u"]
      },
      "audio/x-ms-wax": {
        source: "apache",
        extensions: ["wax"]
      },
      "audio/x-ms-wma": {
        source: "apache",
        extensions: ["wma"]
      },
      "audio/x-pn-realaudio": {
        source: "apache",
        extensions: ["ram", "ra"]
      },
      "audio/x-pn-realaudio-plugin": {
        source: "apache",
        extensions: ["rmp"]
      },
      "audio/x-realaudio": {
        source: "nginx",
        extensions: ["ra"]
      },
      "audio/x-tta": {
        source: "apache"
      },
      "audio/x-wav": {
        source: "apache",
        extensions: ["wav"]
      },
      "audio/xm": {
        source: "apache",
        extensions: ["xm"]
      },
      "chemical/x-cdx": {
        source: "apache",
        extensions: ["cdx"]
      },
      "chemical/x-cif": {
        source: "apache",
        extensions: ["cif"]
      },
      "chemical/x-cmdf": {
        source: "apache",
        extensions: ["cmdf"]
      },
      "chemical/x-cml": {
        source: "apache",
        extensions: ["cml"]
      },
      "chemical/x-csml": {
        source: "apache",
        extensions: ["csml"]
      },
      "chemical/x-pdb": {
        source: "apache"
      },
      "chemical/x-xyz": {
        source: "apache",
        extensions: ["xyz"]
      },
      "font/collection": {
        source: "iana",
        extensions: ["ttc"]
      },
      "font/otf": {
        source: "iana",
        compressible: true,
        extensions: ["otf"]
      },
      "font/sfnt": {
        source: "iana"
      },
      "font/ttf": {
        source: "iana",
        compressible: true,
        extensions: ["ttf"]
      },
      "font/woff": {
        source: "iana",
        extensions: ["woff"]
      },
      "font/woff2": {
        source: "iana",
        extensions: ["woff2"]
      },
      "image/aces": {
        source: "iana",
        extensions: ["exr"]
      },
      "image/apng": {
        compressible: false,
        extensions: ["apng"]
      },
      "image/avci": {
        source: "iana",
        extensions: ["avci"]
      },
      "image/avcs": {
        source: "iana",
        extensions: ["avcs"]
      },
      "image/avif": {
        source: "iana",
        compressible: false,
        extensions: ["avif"]
      },
      "image/bmp": {
        source: "iana",
        compressible: true,
        extensions: ["bmp"]
      },
      "image/cgm": {
        source: "iana",
        extensions: ["cgm"]
      },
      "image/dicom-rle": {
        source: "iana",
        extensions: ["drle"]
      },
      "image/emf": {
        source: "iana",
        extensions: ["emf"]
      },
      "image/fits": {
        source: "iana",
        extensions: ["fits"]
      },
      "image/g3fax": {
        source: "iana",
        extensions: ["g3"]
      },
      "image/gif": {
        source: "iana",
        compressible: false,
        extensions: ["gif"]
      },
      "image/heic": {
        source: "iana",
        extensions: ["heic"]
      },
      "image/heic-sequence": {
        source: "iana",
        extensions: ["heics"]
      },
      "image/heif": {
        source: "iana",
        extensions: ["heif"]
      },
      "image/heif-sequence": {
        source: "iana",
        extensions: ["heifs"]
      },
      "image/hej2k": {
        source: "iana",
        extensions: ["hej2"]
      },
      "image/hsj2": {
        source: "iana",
        extensions: ["hsj2"]
      },
      "image/ief": {
        source: "iana",
        extensions: ["ief"]
      },
      "image/jls": {
        source: "iana",
        extensions: ["jls"]
      },
      "image/jp2": {
        source: "iana",
        compressible: false,
        extensions: ["jp2", "jpg2"]
      },
      "image/jpeg": {
        source: "iana",
        compressible: false,
        extensions: ["jpeg", "jpg", "jpe"]
      },
      "image/jph": {
        source: "iana",
        extensions: ["jph"]
      },
      "image/jphc": {
        source: "iana",
        extensions: ["jhc"]
      },
      "image/jpm": {
        source: "iana",
        compressible: false,
        extensions: ["jpm"]
      },
      "image/jpx": {
        source: "iana",
        compressible: false,
        extensions: ["jpx", "jpf"]
      },
      "image/jxr": {
        source: "iana",
        extensions: ["jxr"]
      },
      "image/jxra": {
        source: "iana",
        extensions: ["jxra"]
      },
      "image/jxrs": {
        source: "iana",
        extensions: ["jxrs"]
      },
      "image/jxs": {
        source: "iana",
        extensions: ["jxs"]
      },
      "image/jxsc": {
        source: "iana",
        extensions: ["jxsc"]
      },
      "image/jxsi": {
        source: "iana",
        extensions: ["jxsi"]
      },
      "image/jxss": {
        source: "iana",
        extensions: ["jxss"]
      },
      "image/ktx": {
        source: "iana",
        extensions: ["ktx"]
      },
      "image/ktx2": {
        source: "iana",
        extensions: ["ktx2"]
      },
      "image/naplps": {
        source: "iana"
      },
      "image/pjpeg": {
        compressible: false
      },
      "image/png": {
        source: "iana",
        compressible: false,
        extensions: ["png"]
      },
      "image/prs.btif": {
        source: "iana",
        extensions: ["btif"]
      },
      "image/prs.pti": {
        source: "iana",
        extensions: ["pti"]
      },
      "image/pwg-raster": {
        source: "iana"
      },
      "image/sgi": {
        source: "apache",
        extensions: ["sgi"]
      },
      "image/svg+xml": {
        source: "iana",
        compressible: true,
        extensions: ["svg", "svgz"]
      },
      "image/t38": {
        source: "iana",
        extensions: ["t38"]
      },
      "image/tiff": {
        source: "iana",
        compressible: false,
        extensions: ["tif", "tiff"]
      },
      "image/tiff-fx": {
        source: "iana",
        extensions: ["tfx"]
      },
      "image/vnd.adobe.photoshop": {
        source: "iana",
        compressible: true,
        extensions: ["psd"]
      },
      "image/vnd.airzip.accelerator.azv": {
        source: "iana",
        extensions: ["azv"]
      },
      "image/vnd.cns.inf2": {
        source: "iana"
      },
      "image/vnd.dece.graphic": {
        source: "iana",
        extensions: ["uvi", "uvvi", "uvg", "uvvg"]
      },
      "image/vnd.djvu": {
        source: "iana",
        extensions: ["djvu", "djv"]
      },
      "image/vnd.dvb.subtitle": {
        source: "iana",
        extensions: ["sub"]
      },
      "image/vnd.dwg": {
        source: "iana",
        extensions: ["dwg"]
      },
      "image/vnd.dxf": {
        source: "iana",
        extensions: ["dxf"]
      },
      "image/vnd.fastbidsheet": {
        source: "iana",
        extensions: ["fbs"]
      },
      "image/vnd.fpx": {
        source: "iana",
        extensions: ["fpx"]
      },
      "image/vnd.fst": {
        source: "iana",
        extensions: ["fst"]
      },
      "image/vnd.fujixerox.edmics-mmr": {
        source: "iana",
        extensions: ["mmr"]
      },
      "image/vnd.fujixerox.edmics-rlc": {
        source: "iana",
        extensions: ["rlc"]
      },
      "image/vnd.globalgraphics.pgb": {
        source: "iana"
      },
      "image/vnd.microsoft.icon": {
        source: "iana",
        compressible: true,
        extensions: ["ico"]
      },
      "image/vnd.mix": {
        source: "iana"
      },
      "image/vnd.mozilla.apng": {
        source: "iana"
      },
      "image/vnd.ms-dds": {
        compressible: true,
        extensions: ["dds"]
      },
      "image/vnd.ms-modi": {
        source: "iana",
        extensions: ["mdi"]
      },
      "image/vnd.ms-photo": {
        source: "apache",
        extensions: ["wdp"]
      },
      "image/vnd.net-fpx": {
        source: "iana",
        extensions: ["npx"]
      },
      "image/vnd.pco.b16": {
        source: "iana",
        extensions: ["b16"]
      },
      "image/vnd.radiance": {
        source: "iana"
      },
      "image/vnd.sealed.png": {
        source: "iana"
      },
      "image/vnd.sealedmedia.softseal.gif": {
        source: "iana"
      },
      "image/vnd.sealedmedia.softseal.jpg": {
        source: "iana"
      },
      "image/vnd.svf": {
        source: "iana"
      },
      "image/vnd.tencent.tap": {
        source: "iana",
        extensions: ["tap"]
      },
      "image/vnd.valve.source.texture": {
        source: "iana",
        extensions: ["vtf"]
      },
      "image/vnd.wap.wbmp": {
        source: "iana",
        extensions: ["wbmp"]
      },
      "image/vnd.xiff": {
        source: "iana",
        extensions: ["xif"]
      },
      "image/vnd.zbrush.pcx": {
        source: "iana",
        extensions: ["pcx"]
      },
      "image/webp": {
        source: "apache",
        extensions: ["webp"]
      },
      "image/wmf": {
        source: "iana",
        extensions: ["wmf"]
      },
      "image/x-3ds": {
        source: "apache",
        extensions: ["3ds"]
      },
      "image/x-cmu-raster": {
        source: "apache",
        extensions: ["ras"]
      },
      "image/x-cmx": {
        source: "apache",
        extensions: ["cmx"]
      },
      "image/x-freehand": {
        source: "apache",
        extensions: ["fh", "fhc", "fh4", "fh5", "fh7"]
      },
      "image/x-icon": {
        source: "apache",
        compressible: true,
        extensions: ["ico"]
      },
      "image/x-jng": {
        source: "nginx",
        extensions: ["jng"]
      },
      "image/x-mrsid-image": {
        source: "apache",
        extensions: ["sid"]
      },
      "image/x-ms-bmp": {
        source: "nginx",
        compressible: true,
        extensions: ["bmp"]
      },
      "image/x-pcx": {
        source: "apache",
        extensions: ["pcx"]
      },
      "image/x-pict": {
        source: "apache",
        extensions: ["pic", "pct"]
      },
      "image/x-portable-anymap": {
        source: "apache",
        extensions: ["pnm"]
      },
      "image/x-portable-bitmap": {
        source: "apache",
        extensions: ["pbm"]
      },
      "image/x-portable-graymap": {
        source: "apache",
        extensions: ["pgm"]
      },
      "image/x-portable-pixmap": {
        source: "apache",
        extensions: ["ppm"]
      },
      "image/x-rgb": {
        source: "apache",
        extensions: ["rgb"]
      },
      "image/x-tga": {
        source: "apache",
        extensions: ["tga"]
      },
      "image/x-xbitmap": {
        source: "apache",
        extensions: ["xbm"]
      },
      "image/x-xcf": {
        compressible: false
      },
      "image/x-xpixmap": {
        source: "apache",
        extensions: ["xpm"]
      },
      "image/x-xwindowdump": {
        source: "apache",
        extensions: ["xwd"]
      },
      "message/cpim": {
        source: "iana"
      },
      "message/delivery-status": {
        source: "iana"
      },
      "message/disposition-notification": {
        source: "iana",
        extensions: [
          "disposition-notification"
        ]
      },
      "message/external-body": {
        source: "iana"
      },
      "message/feedback-report": {
        source: "iana"
      },
      "message/global": {
        source: "iana",
        extensions: ["u8msg"]
      },
      "message/global-delivery-status": {
        source: "iana",
        extensions: ["u8dsn"]
      },
      "message/global-disposition-notification": {
        source: "iana",
        extensions: ["u8mdn"]
      },
      "message/global-headers": {
        source: "iana",
        extensions: ["u8hdr"]
      },
      "message/http": {
        source: "iana",
        compressible: false
      },
      "message/imdn+xml": {
        source: "iana",
        compressible: true
      },
      "message/news": {
        source: "iana"
      },
      "message/partial": {
        source: "iana",
        compressible: false
      },
      "message/rfc822": {
        source: "iana",
        compressible: true,
        extensions: ["eml", "mime"]
      },
      "message/s-http": {
        source: "iana"
      },
      "message/sip": {
        source: "iana"
      },
      "message/sipfrag": {
        source: "iana"
      },
      "message/tracking-status": {
        source: "iana"
      },
      "message/vnd.si.simp": {
        source: "iana"
      },
      "message/vnd.wfa.wsc": {
        source: "iana",
        extensions: ["wsc"]
      },
      "model/3mf": {
        source: "iana",
        extensions: ["3mf"]
      },
      "model/e57": {
        source: "iana"
      },
      "model/gltf+json": {
        source: "iana",
        compressible: true,
        extensions: ["gltf"]
      },
      "model/gltf-binary": {
        source: "iana",
        compressible: true,
        extensions: ["glb"]
      },
      "model/iges": {
        source: "iana",
        compressible: false,
        extensions: ["igs", "iges"]
      },
      "model/mesh": {
        source: "iana",
        compressible: false,
        extensions: ["msh", "mesh", "silo"]
      },
      "model/mtl": {
        source: "iana",
        extensions: ["mtl"]
      },
      "model/obj": {
        source: "iana",
        extensions: ["obj"]
      },
      "model/step": {
        source: "iana"
      },
      "model/step+xml": {
        source: "iana",
        compressible: true,
        extensions: ["stpx"]
      },
      "model/step+zip": {
        source: "iana",
        compressible: false,
        extensions: ["stpz"]
      },
      "model/step-xml+zip": {
        source: "iana",
        compressible: false,
        extensions: ["stpxz"]
      },
      "model/stl": {
        source: "iana",
        extensions: ["stl"]
      },
      "model/vnd.collada+xml": {
        source: "iana",
        compressible: true,
        extensions: ["dae"]
      },
      "model/vnd.dwf": {
        source: "iana",
        extensions: ["dwf"]
      },
      "model/vnd.flatland.3dml": {
        source: "iana"
      },
      "model/vnd.gdl": {
        source: "iana",
        extensions: ["gdl"]
      },
      "model/vnd.gs-gdl": {
        source: "apache"
      },
      "model/vnd.gs.gdl": {
        source: "iana"
      },
      "model/vnd.gtw": {
        source: "iana",
        extensions: ["gtw"]
      },
      "model/vnd.moml+xml": {
        source: "iana",
        compressible: true
      },
      "model/vnd.mts": {
        source: "iana",
        extensions: ["mts"]
      },
      "model/vnd.opengex": {
        source: "iana",
        extensions: ["ogex"]
      },
      "model/vnd.parasolid.transmit.binary": {
        source: "iana",
        extensions: ["x_b"]
      },
      "model/vnd.parasolid.transmit.text": {
        source: "iana",
        extensions: ["x_t"]
      },
      "model/vnd.pytha.pyox": {
        source: "iana"
      },
      "model/vnd.rosette.annotated-data-model": {
        source: "iana"
      },
      "model/vnd.sap.vds": {
        source: "iana",
        extensions: ["vds"]
      },
      "model/vnd.usdz+zip": {
        source: "iana",
        compressible: false,
        extensions: ["usdz"]
      },
      "model/vnd.valve.source.compiled-map": {
        source: "iana",
        extensions: ["bsp"]
      },
      "model/vnd.vtu": {
        source: "iana",
        extensions: ["vtu"]
      },
      "model/vrml": {
        source: "iana",
        compressible: false,
        extensions: ["wrl", "vrml"]
      },
      "model/x3d+binary": {
        source: "apache",
        compressible: false,
        extensions: ["x3db", "x3dbz"]
      },
      "model/x3d+fastinfoset": {
        source: "iana",
        extensions: ["x3db"]
      },
      "model/x3d+vrml": {
        source: "apache",
        compressible: false,
        extensions: ["x3dv", "x3dvz"]
      },
      "model/x3d+xml": {
        source: "iana",
        compressible: true,
        extensions: ["x3d", "x3dz"]
      },
      "model/x3d-vrml": {
        source: "iana",
        extensions: ["x3dv"]
      },
      "multipart/alternative": {
        source: "iana",
        compressible: false
      },
      "multipart/appledouble": {
        source: "iana"
      },
      "multipart/byteranges": {
        source: "iana"
      },
      "multipart/digest": {
        source: "iana"
      },
      "multipart/encrypted": {
        source: "iana",
        compressible: false
      },
      "multipart/form-data": {
        source: "iana",
        compressible: false
      },
      "multipart/header-set": {
        source: "iana"
      },
      "multipart/mixed": {
        source: "iana"
      },
      "multipart/multilingual": {
        source: "iana"
      },
      "multipart/parallel": {
        source: "iana"
      },
      "multipart/related": {
        source: "iana",
        compressible: false
      },
      "multipart/report": {
        source: "iana"
      },
      "multipart/signed": {
        source: "iana",
        compressible: false
      },
      "multipart/vnd.bint.med-plus": {
        source: "iana"
      },
      "multipart/voice-message": {
        source: "iana"
      },
      "multipart/x-mixed-replace": {
        source: "iana"
      },
      "text/1d-interleaved-parityfec": {
        source: "iana"
      },
      "text/cache-manifest": {
        source: "iana",
        compressible: true,
        extensions: ["appcache", "manifest"]
      },
      "text/calendar": {
        source: "iana",
        extensions: ["ics", "ifb"]
      },
      "text/calender": {
        compressible: true
      },
      "text/cmd": {
        compressible: true
      },
      "text/coffeescript": {
        extensions: ["coffee", "litcoffee"]
      },
      "text/cql": {
        source: "iana"
      },
      "text/cql-expression": {
        source: "iana"
      },
      "text/cql-identifier": {
        source: "iana"
      },
      "text/css": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["css"]
      },
      "text/csv": {
        source: "iana",
        compressible: true,
        extensions: ["csv"]
      },
      "text/csv-schema": {
        source: "iana"
      },
      "text/directory": {
        source: "iana"
      },
      "text/dns": {
        source: "iana"
      },
      "text/ecmascript": {
        source: "iana"
      },
      "text/encaprtp": {
        source: "iana"
      },
      "text/enriched": {
        source: "iana"
      },
      "text/fhirpath": {
        source: "iana"
      },
      "text/flexfec": {
        source: "iana"
      },
      "text/fwdred": {
        source: "iana"
      },
      "text/gff3": {
        source: "iana"
      },
      "text/grammar-ref-list": {
        source: "iana"
      },
      "text/html": {
        source: "iana",
        compressible: true,
        extensions: ["html", "htm", "shtml"]
      },
      "text/jade": {
        extensions: ["jade"]
      },
      "text/javascript": {
        source: "iana",
        compressible: true
      },
      "text/jcr-cnd": {
        source: "iana"
      },
      "text/jsx": {
        compressible: true,
        extensions: ["jsx"]
      },
      "text/less": {
        compressible: true,
        extensions: ["less"]
      },
      "text/markdown": {
        source: "iana",
        compressible: true,
        extensions: ["markdown", "md"]
      },
      "text/mathml": {
        source: "nginx",
        extensions: ["mml"]
      },
      "text/mdx": {
        compressible: true,
        extensions: ["mdx"]
      },
      "text/mizar": {
        source: "iana"
      },
      "text/n3": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["n3"]
      },
      "text/parameters": {
        source: "iana",
        charset: "UTF-8"
      },
      "text/parityfec": {
        source: "iana"
      },
      "text/plain": {
        source: "iana",
        compressible: true,
        extensions: ["txt", "text", "conf", "def", "list", "log", "in", "ini"]
      },
      "text/provenance-notation": {
        source: "iana",
        charset: "UTF-8"
      },
      "text/prs.fallenstein.rst": {
        source: "iana"
      },
      "text/prs.lines.tag": {
        source: "iana",
        extensions: ["dsc"]
      },
      "text/prs.prop.logic": {
        source: "iana"
      },
      "text/raptorfec": {
        source: "iana"
      },
      "text/red": {
        source: "iana"
      },
      "text/rfc822-headers": {
        source: "iana"
      },
      "text/richtext": {
        source: "iana",
        compressible: true,
        extensions: ["rtx"]
      },
      "text/rtf": {
        source: "iana",
        compressible: true,
        extensions: ["rtf"]
      },
      "text/rtp-enc-aescm128": {
        source: "iana"
      },
      "text/rtploopback": {
        source: "iana"
      },
      "text/rtx": {
        source: "iana"
      },
      "text/sgml": {
        source: "iana",
        extensions: ["sgml", "sgm"]
      },
      "text/shaclc": {
        source: "iana"
      },
      "text/shex": {
        source: "iana",
        extensions: ["shex"]
      },
      "text/slim": {
        extensions: ["slim", "slm"]
      },
      "text/spdx": {
        source: "iana",
        extensions: ["spdx"]
      },
      "text/strings": {
        source: "iana"
      },
      "text/stylus": {
        extensions: ["stylus", "styl"]
      },
      "text/t140": {
        source: "iana"
      },
      "text/tab-separated-values": {
        source: "iana",
        compressible: true,
        extensions: ["tsv"]
      },
      "text/troff": {
        source: "iana",
        extensions: ["t", "tr", "roff", "man", "me", "ms"]
      },
      "text/turtle": {
        source: "iana",
        charset: "UTF-8",
        extensions: ["ttl"]
      },
      "text/ulpfec": {
        source: "iana"
      },
      "text/uri-list": {
        source: "iana",
        compressible: true,
        extensions: ["uri", "uris", "urls"]
      },
      "text/vcard": {
        source: "iana",
        compressible: true,
        extensions: ["vcard"]
      },
      "text/vnd.a": {
        source: "iana"
      },
      "text/vnd.abc": {
        source: "iana"
      },
      "text/vnd.ascii-art": {
        source: "iana"
      },
      "text/vnd.curl": {
        source: "iana",
        extensions: ["curl"]
      },
      "text/vnd.curl.dcurl": {
        source: "apache",
        extensions: ["dcurl"]
      },
      "text/vnd.curl.mcurl": {
        source: "apache",
        extensions: ["mcurl"]
      },
      "text/vnd.curl.scurl": {
        source: "apache",
        extensions: ["scurl"]
      },
      "text/vnd.debian.copyright": {
        source: "iana",
        charset: "UTF-8"
      },
      "text/vnd.dmclientscript": {
        source: "iana"
      },
      "text/vnd.dvb.subtitle": {
        source: "iana",
        extensions: ["sub"]
      },
      "text/vnd.esmertec.theme-descriptor": {
        source: "iana",
        charset: "UTF-8"
      },
      "text/vnd.familysearch.gedcom": {
        source: "iana",
        extensions: ["ged"]
      },
      "text/vnd.ficlab.flt": {
        source: "iana"
      },
      "text/vnd.fly": {
        source: "iana",
        extensions: ["fly"]
      },
      "text/vnd.fmi.flexstor": {
        source: "iana",
        extensions: ["flx"]
      },
      "text/vnd.gml": {
        source: "iana"
      },
      "text/vnd.graphviz": {
        source: "iana",
        extensions: ["gv"]
      },
      "text/vnd.hans": {
        source: "iana"
      },
      "text/vnd.hgl": {
        source: "iana"
      },
      "text/vnd.in3d.3dml": {
        source: "iana",
        extensions: ["3dml"]
      },
      "text/vnd.in3d.spot": {
        source: "iana",
        extensions: ["spot"]
      },
      "text/vnd.iptc.newsml": {
        source: "iana"
      },
      "text/vnd.iptc.nitf": {
        source: "iana"
      },
      "text/vnd.latex-z": {
        source: "iana"
      },
      "text/vnd.motorola.reflex": {
        source: "iana"
      },
      "text/vnd.ms-mediapackage": {
        source: "iana"
      },
      "text/vnd.net2phone.commcenter.command": {
        source: "iana"
      },
      "text/vnd.radisys.msml-basic-layout": {
        source: "iana"
      },
      "text/vnd.senx.warpscript": {
        source: "iana"
      },
      "text/vnd.si.uricatalogue": {
        source: "iana"
      },
      "text/vnd.sosi": {
        source: "iana"
      },
      "text/vnd.sun.j2me.app-descriptor": {
        source: "iana",
        charset: "UTF-8",
        extensions: ["jad"]
      },
      "text/vnd.trolltech.linguist": {
        source: "iana",
        charset: "UTF-8"
      },
      "text/vnd.wap.si": {
        source: "iana"
      },
      "text/vnd.wap.sl": {
        source: "iana"
      },
      "text/vnd.wap.wml": {
        source: "iana",
        extensions: ["wml"]
      },
      "text/vnd.wap.wmlscript": {
        source: "iana",
        extensions: ["wmls"]
      },
      "text/vtt": {
        source: "iana",
        charset: "UTF-8",
        compressible: true,
        extensions: ["vtt"]
      },
      "text/x-asm": {
        source: "apache",
        extensions: ["s", "asm"]
      },
      "text/x-c": {
        source: "apache",
        extensions: ["c", "cc", "cxx", "cpp", "h", "hh", "dic"]
      },
      "text/x-component": {
        source: "nginx",
        extensions: ["htc"]
      },
      "text/x-fortran": {
        source: "apache",
        extensions: ["f", "for", "f77", "f90"]
      },
      "text/x-gwt-rpc": {
        compressible: true
      },
      "text/x-handlebars-template": {
        extensions: ["hbs"]
      },
      "text/x-java-source": {
        source: "apache",
        extensions: ["java"]
      },
      "text/x-jquery-tmpl": {
        compressible: true
      },
      "text/x-lua": {
        extensions: ["lua"]
      },
      "text/x-markdown": {
        compressible: true,
        extensions: ["mkd"]
      },
      "text/x-nfo": {
        source: "apache",
        extensions: ["nfo"]
      },
      "text/x-opml": {
        source: "apache",
        extensions: ["opml"]
      },
      "text/x-org": {
        compressible: true,
        extensions: ["org"]
      },
      "text/x-pascal": {
        source: "apache",
        extensions: ["p", "pas"]
      },
      "text/x-processing": {
        compressible: true,
        extensions: ["pde"]
      },
      "text/x-sass": {
        extensions: ["sass"]
      },
      "text/x-scss": {
        extensions: ["scss"]
      },
      "text/x-setext": {
        source: "apache",
        extensions: ["etx"]
      },
      "text/x-sfv": {
        source: "apache",
        extensions: ["sfv"]
      },
      "text/x-suse-ymp": {
        compressible: true,
        extensions: ["ymp"]
      },
      "text/x-uuencode": {
        source: "apache",
        extensions: ["uu"]
      },
      "text/x-vcalendar": {
        source: "apache",
        extensions: ["vcs"]
      },
      "text/x-vcard": {
        source: "apache",
        extensions: ["vcf"]
      },
      "text/xml": {
        source: "iana",
        compressible: true,
        extensions: ["xml"]
      },
      "text/xml-external-parsed-entity": {
        source: "iana"
      },
      "text/yaml": {
        compressible: true,
        extensions: ["yaml", "yml"]
      },
      "video/1d-interleaved-parityfec": {
        source: "iana"
      },
      "video/3gpp": {
        source: "iana",
        extensions: ["3gp", "3gpp"]
      },
      "video/3gpp-tt": {
        source: "iana"
      },
      "video/3gpp2": {
        source: "iana",
        extensions: ["3g2"]
      },
      "video/av1": {
        source: "iana"
      },
      "video/bmpeg": {
        source: "iana"
      },
      "video/bt656": {
        source: "iana"
      },
      "video/celb": {
        source: "iana"
      },
      "video/dv": {
        source: "iana"
      },
      "video/encaprtp": {
        source: "iana"
      },
      "video/ffv1": {
        source: "iana"
      },
      "video/flexfec": {
        source: "iana"
      },
      "video/h261": {
        source: "iana",
        extensions: ["h261"]
      },
      "video/h263": {
        source: "iana",
        extensions: ["h263"]
      },
      "video/h263-1998": {
        source: "iana"
      },
      "video/h263-2000": {
        source: "iana"
      },
      "video/h264": {
        source: "iana",
        extensions: ["h264"]
      },
      "video/h264-rcdo": {
        source: "iana"
      },
      "video/h264-svc": {
        source: "iana"
      },
      "video/h265": {
        source: "iana"
      },
      "video/iso.segment": {
        source: "iana",
        extensions: ["m4s"]
      },
      "video/jpeg": {
        source: "iana",
        extensions: ["jpgv"]
      },
      "video/jpeg2000": {
        source: "iana"
      },
      "video/jpm": {
        source: "apache",
        extensions: ["jpm", "jpgm"]
      },
      "video/jxsv": {
        source: "iana"
      },
      "video/mj2": {
        source: "iana",
        extensions: ["mj2", "mjp2"]
      },
      "video/mp1s": {
        source: "iana"
      },
      "video/mp2p": {
        source: "iana"
      },
      "video/mp2t": {
        source: "iana",
        extensions: ["ts"]
      },
      "video/mp4": {
        source: "iana",
        compressible: false,
        extensions: ["mp4", "mp4v", "mpg4"]
      },
      "video/mp4v-es": {
        source: "iana"
      },
      "video/mpeg": {
        source: "iana",
        compressible: false,
        extensions: ["mpeg", "mpg", "mpe", "m1v", "m2v"]
      },
      "video/mpeg4-generic": {
        source: "iana"
      },
      "video/mpv": {
        source: "iana"
      },
      "video/nv": {
        source: "iana"
      },
      "video/ogg": {
        source: "iana",
        compressible: false,
        extensions: ["ogv"]
      },
      "video/parityfec": {
        source: "iana"
      },
      "video/pointer": {
        source: "iana"
      },
      "video/quicktime": {
        source: "iana",
        compressible: false,
        extensions: ["qt", "mov"]
      },
      "video/raptorfec": {
        source: "iana"
      },
      "video/raw": {
        source: "iana"
      },
      "video/rtp-enc-aescm128": {
        source: "iana"
      },
      "video/rtploopback": {
        source: "iana"
      },
      "video/rtx": {
        source: "iana"
      },
      "video/scip": {
        source: "iana"
      },
      "video/smpte291": {
        source: "iana"
      },
      "video/smpte292m": {
        source: "iana"
      },
      "video/ulpfec": {
        source: "iana"
      },
      "video/vc1": {
        source: "iana"
      },
      "video/vc2": {
        source: "iana"
      },
      "video/vnd.cctv": {
        source: "iana"
      },
      "video/vnd.dece.hd": {
        source: "iana",
        extensions: ["uvh", "uvvh"]
      },
      "video/vnd.dece.mobile": {
        source: "iana",
        extensions: ["uvm", "uvvm"]
      },
      "video/vnd.dece.mp4": {
        source: "iana"
      },
      "video/vnd.dece.pd": {
        source: "iana",
        extensions: ["uvp", "uvvp"]
      },
      "video/vnd.dece.sd": {
        source: "iana",
        extensions: ["uvs", "uvvs"]
      },
      "video/vnd.dece.video": {
        source: "iana",
        extensions: ["uvv", "uvvv"]
      },
      "video/vnd.directv.mpeg": {
        source: "iana"
      },
      "video/vnd.directv.mpeg-tts": {
        source: "iana"
      },
      "video/vnd.dlna.mpeg-tts": {
        source: "iana"
      },
      "video/vnd.dvb.file": {
        source: "iana",
        extensions: ["dvb"]
      },
      "video/vnd.fvt": {
        source: "iana",
        extensions: ["fvt"]
      },
      "video/vnd.hns.video": {
        source: "iana"
      },
      "video/vnd.iptvforum.1dparityfec-1010": {
        source: "iana"
      },
      "video/vnd.iptvforum.1dparityfec-2005": {
        source: "iana"
      },
      "video/vnd.iptvforum.2dparityfec-1010": {
        source: "iana"
      },
      "video/vnd.iptvforum.2dparityfec-2005": {
        source: "iana"
      },
      "video/vnd.iptvforum.ttsavc": {
        source: "iana"
      },
      "video/vnd.iptvforum.ttsmpeg2": {
        source: "iana"
      },
      "video/vnd.motorola.video": {
        source: "iana"
      },
      "video/vnd.motorola.videop": {
        source: "iana"
      },
      "video/vnd.mpegurl": {
        source: "iana",
        extensions: ["mxu", "m4u"]
      },
      "video/vnd.ms-playready.media.pyv": {
        source: "iana",
        extensions: ["pyv"]
      },
      "video/vnd.nokia.interleaved-multimedia": {
        source: "iana"
      },
      "video/vnd.nokia.mp4vr": {
        source: "iana"
      },
      "video/vnd.nokia.videovoip": {
        source: "iana"
      },
      "video/vnd.objectvideo": {
        source: "iana"
      },
      "video/vnd.radgamettools.bink": {
        source: "iana"
      },
      "video/vnd.radgamettools.smacker": {
        source: "iana"
      },
      "video/vnd.sealed.mpeg1": {
        source: "iana"
      },
      "video/vnd.sealed.mpeg4": {
        source: "iana"
      },
      "video/vnd.sealed.swf": {
        source: "iana"
      },
      "video/vnd.sealedmedia.softseal.mov": {
        source: "iana"
      },
      "video/vnd.uvvu.mp4": {
        source: "iana",
        extensions: ["uvu", "uvvu"]
      },
      "video/vnd.vivo": {
        source: "iana",
        extensions: ["viv"]
      },
      "video/vnd.youtube.yt": {
        source: "iana"
      },
      "video/vp8": {
        source: "iana"
      },
      "video/vp9": {
        source: "iana"
      },
      "video/webm": {
        source: "apache",
        compressible: false,
        extensions: ["webm"]
      },
      "video/x-f4v": {
        source: "apache",
        extensions: ["f4v"]
      },
      "video/x-fli": {
        source: "apache",
        extensions: ["fli"]
      },
      "video/x-flv": {
        source: "apache",
        compressible: false,
        extensions: ["flv"]
      },
      "video/x-m4v": {
        source: "apache",
        extensions: ["m4v"]
      },
      "video/x-matroska": {
        source: "apache",
        compressible: false,
        extensions: ["mkv", "mk3d", "mks"]
      },
      "video/x-mng": {
        source: "apache",
        extensions: ["mng"]
      },
      "video/x-ms-asf": {
        source: "apache",
        extensions: ["asf", "asx"]
      },
      "video/x-ms-vob": {
        source: "apache",
        extensions: ["vob"]
      },
      "video/x-ms-wm": {
        source: "apache",
        extensions: ["wm"]
      },
      "video/x-ms-wmv": {
        source: "apache",
        compressible: false,
        extensions: ["wmv"]
      },
      "video/x-ms-wmx": {
        source: "apache",
        extensions: ["wmx"]
      },
      "video/x-ms-wvx": {
        source: "apache",
        extensions: ["wvx"]
      },
      "video/x-msvideo": {
        source: "apache",
        extensions: ["avi"]
      },
      "video/x-sgi-movie": {
        source: "apache",
        extensions: ["movie"]
      },
      "video/x-smv": {
        source: "apache",
        extensions: ["smv"]
      },
      "x-conference/x-cooltalk": {
        source: "apache",
        extensions: ["ice"]
      },
      "x-shader/x-fragment": {
        compressible: true
      },
      "x-shader/x-vertex": {
        compressible: true
      }
    };
  }
});

// ../../../node_modules/.pnpm/mime-db@1.52.0/node_modules/mime-db/index.js
var require_mime_db = __commonJS({
  "../../../node_modules/.pnpm/mime-db@1.52.0/node_modules/mime-db/index.js"(exports, module) {
    module.exports = require_db();
  }
});

// ../../../node_modules/.pnpm/mime-types@2.1.35/node_modules/mime-types/index.js
var require_mime_types = __commonJS({
  "../../../node_modules/.pnpm/mime-types@2.1.35/node_modules/mime-types/index.js"(exports) {
    "use strict";
    var db = require_mime_db();
    var extname = __require("path").extname;
    var EXTRACT_TYPE_REGEXP = /^\s*([^;\s]*)(?:;|\s|$)/;
    var TEXT_TYPE_REGEXP = /^text\//i;
    exports.charset = charset;
    exports.charsets = { lookup: charset };
    exports.contentType = contentType;
    exports.extension = extension;
    exports.extensions = /* @__PURE__ */ Object.create(null);
    exports.lookup = lookup;
    exports.types = /* @__PURE__ */ Object.create(null);
    populateMaps(exports.extensions, exports.types);
    function charset(type) {
      if (!type || typeof type !== "string") {
        return false;
      }
      var match = EXTRACT_TYPE_REGEXP.exec(type);
      var mime = match && db[match[1].toLowerCase()];
      if (mime && mime.charset) {
        return mime.charset;
      }
      if (match && TEXT_TYPE_REGEXP.test(match[1])) {
        return "UTF-8";
      }
      return false;
    }
    function contentType(str) {
      if (!str || typeof str !== "string") {
        return false;
      }
      var mime = str.indexOf("/") === -1 ? exports.lookup(str) : str;
      if (!mime) {
        return false;
      }
      if (mime.indexOf("charset") === -1) {
        var charset2 = exports.charset(mime);
        if (charset2) mime += "; charset=" + charset2.toLowerCase();
      }
      return mime;
    }
    function extension(type) {
      if (!type || typeof type !== "string") {
        return false;
      }
      var match = EXTRACT_TYPE_REGEXP.exec(type);
      var exts = match && exports.extensions[match[1].toLowerCase()];
      if (!exts || !exts.length) {
        return false;
      }
      return exts[0];
    }
    function lookup(path) {
      if (!path || typeof path !== "string") {
        return false;
      }
      var extension2 = extname("x." + path).toLowerCase().substr(1);
      if (!extension2) {
        return false;
      }
      return exports.types[extension2] || false;
    }
    function populateMaps(extensions, types) {
      var preference = ["nginx", "apache", void 0, "iana"];
      Object.keys(db).forEach(function forEachMimeType(type) {
        var mime = db[type];
        var exts = mime.extensions;
        if (!exts || !exts.length) {
          return;
        }
        extensions[type] = exts;
        for (var i = 0; i < exts.length; i++) {
          var extension2 = exts[i];
          if (types[extension2]) {
            var from = preference.indexOf(db[types[extension2]].source);
            var to = preference.indexOf(mime.source);
            if (types[extension2] !== "application/octet-stream" && (from > to || from === to && types[extension2].substr(0, 12) === "application/")) {
              continue;
            }
          }
          types[extension2] = type;
        }
      });
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/defer.js
var require_defer = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/defer.js"(exports, module) {
    module.exports = defer;
    function defer(fn) {
      var nextTick = typeof setImmediate == "function" ? setImmediate : typeof process == "object" && typeof process.nextTick == "function" ? process.nextTick : null;
      if (nextTick) {
        nextTick(fn);
      } else {
        setTimeout(fn, 0);
      }
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/async.js
var require_async = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/async.js"(exports, module) {
    var defer = require_defer();
    module.exports = async;
    function async(callback) {
      var isAsync = false;
      defer(function() {
        isAsync = true;
      });
      return function async_callback(err, result) {
        if (isAsync) {
          callback(err, result);
        } else {
          defer(function nextTick_callback() {
            callback(err, result);
          });
        }
      };
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/abort.js
var require_abort = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/abort.js"(exports, module) {
    module.exports = abort;
    function abort(state2) {
      Object.keys(state2.jobs).forEach(clean.bind(state2));
      state2.jobs = {};
    }
    function clean(key) {
      if (typeof this.jobs[key] == "function") {
        this.jobs[key]();
      }
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/iterate.js
var require_iterate = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/iterate.js"(exports, module) {
    var async = require_async();
    var abort = require_abort();
    module.exports = iterate;
    function iterate(list, iterator2, state2, callback) {
      var key = state2["keyedList"] ? state2["keyedList"][state2.index] : state2.index;
      state2.jobs[key] = runJob(iterator2, key, list[key], function(error, output) {
        if (!(key in state2.jobs)) {
          return;
        }
        delete state2.jobs[key];
        if (error) {
          abort(state2);
        } else {
          state2.results[key] = output;
        }
        callback(error, state2.results);
      });
    }
    function runJob(iterator2, key, item, callback) {
      var aborter;
      if (iterator2.length == 2) {
        aborter = iterator2(item, async(callback));
      } else {
        aborter = iterator2(item, key, async(callback));
      }
      return aborter;
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/state.js
var require_state = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/state.js"(exports, module) {
    module.exports = state2;
    function state2(list, sortMethod) {
      var isNamedList = !Array.isArray(list), initState = {
        index: 0,
        keyedList: isNamedList || sortMethod ? Object.keys(list) : null,
        jobs: {},
        results: isNamedList ? {} : [],
        size: isNamedList ? Object.keys(list).length : list.length
      };
      if (sortMethod) {
        initState.keyedList.sort(isNamedList ? sortMethod : function(a, b) {
          return sortMethod(list[a], list[b]);
        });
      }
      return initState;
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/terminator.js
var require_terminator = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/lib/terminator.js"(exports, module) {
    var abort = require_abort();
    var async = require_async();
    module.exports = terminator;
    function terminator(callback) {
      if (!Object.keys(this.jobs).length) {
        return;
      }
      this.index = this.size;
      abort(this);
      async(callback)(null, this.results);
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/parallel.js
var require_parallel = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/parallel.js"(exports, module) {
    var iterate = require_iterate();
    var initState = require_state();
    var terminator = require_terminator();
    module.exports = parallel;
    function parallel(list, iterator2, callback) {
      var state2 = initState(list);
      while (state2.index < (state2["keyedList"] || list).length) {
        iterate(list, iterator2, state2, function(error, result) {
          if (error) {
            callback(error, result);
            return;
          }
          if (Object.keys(state2.jobs).length === 0) {
            callback(null, state2.results);
            return;
          }
        });
        state2.index++;
      }
      return terminator.bind(state2, callback);
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/serialOrdered.js
var require_serialOrdered = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/serialOrdered.js"(exports, module) {
    var iterate = require_iterate();
    var initState = require_state();
    var terminator = require_terminator();
    module.exports = serialOrdered;
    module.exports.ascending = ascending;
    module.exports.descending = descending;
    function serialOrdered(list, iterator2, sortMethod, callback) {
      var state2 = initState(list, sortMethod);
      iterate(list, iterator2, state2, function iteratorHandler(error, result) {
        if (error) {
          callback(error, result);
          return;
        }
        state2.index++;
        if (state2.index < (state2["keyedList"] || list).length) {
          iterate(list, iterator2, state2, iteratorHandler);
          return;
        }
        callback(null, state2.results);
      });
      return terminator.bind(state2, callback);
    }
    function ascending(a, b) {
      return a < b ? -1 : a > b ? 1 : 0;
    }
    function descending(a, b) {
      return -1 * ascending(a, b);
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/serial.js
var require_serial = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/serial.js"(exports, module) {
    var serialOrdered = require_serialOrdered();
    module.exports = serial;
    function serial(list, iterator2, callback) {
      return serialOrdered(list, iterator2, null, callback);
    }
  }
});

// ../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/index.js
var require_asynckit = __commonJS({
  "../../../node_modules/.pnpm/asynckit@0.4.0/node_modules/asynckit/index.js"(exports, module) {
    module.exports = {
      parallel: require_parallel(),
      serial: require_serial(),
      serialOrdered: require_serialOrdered()
    };
  }
});

// ../../../node_modules/.pnpm/es-object-atoms@1.1.2/node_modules/es-object-atoms/index.js
var require_es_object_atoms = __commonJS({
  "../../../node_modules/.pnpm/es-object-atoms@1.1.2/node_modules/es-object-atoms/index.js"(exports, module) {
    "use strict";
    module.exports = Object;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/index.js
var require_es_errors = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/index.js"(exports, module) {
    "use strict";
    module.exports = Error;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/eval.js
var require_eval = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/eval.js"(exports, module) {
    "use strict";
    module.exports = EvalError;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/range.js
var require_range = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/range.js"(exports, module) {
    "use strict";
    module.exports = RangeError;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/ref.js
var require_ref = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/ref.js"(exports, module) {
    "use strict";
    module.exports = ReferenceError;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/syntax.js
var require_syntax = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/syntax.js"(exports, module) {
    "use strict";
    module.exports = SyntaxError;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/type.js
var require_type = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/type.js"(exports, module) {
    "use strict";
    module.exports = TypeError;
  }
});

// ../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/uri.js
var require_uri = __commonJS({
  "../../../node_modules/.pnpm/es-errors@1.3.0/node_modules/es-errors/uri.js"(exports, module) {
    "use strict";
    module.exports = URIError;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/abs.js
var require_abs = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/abs.js"(exports, module) {
    "use strict";
    module.exports = Math.abs;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/floor.js
var require_floor = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/floor.js"(exports, module) {
    "use strict";
    module.exports = Math.floor;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/max.js
var require_max = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/max.js"(exports, module) {
    "use strict";
    module.exports = Math.max;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/min.js
var require_min = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/min.js"(exports, module) {
    "use strict";
    module.exports = Math.min;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/pow.js
var require_pow = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/pow.js"(exports, module) {
    "use strict";
    module.exports = Math.pow;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/round.js
var require_round = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/round.js"(exports, module) {
    "use strict";
    module.exports = Math.round;
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/isNaN.js
var require_isNaN = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/isNaN.js"(exports, module) {
    "use strict";
    module.exports = Number.isNaN || function isNaN2(a) {
      return a !== a;
    };
  }
});

// ../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/sign.js
var require_sign = __commonJS({
  "../../../node_modules/.pnpm/math-intrinsics@1.1.0/node_modules/math-intrinsics/sign.js"(exports, module) {
    "use strict";
    var $isNaN = require_isNaN();
    module.exports = function sign(number) {
      if ($isNaN(number) || number === 0) {
        return number;
      }
      return number < 0 ? -1 : 1;
    };
  }
});

// ../../../node_modules/.pnpm/gopd@1.2.0/node_modules/gopd/gOPD.js
var require_gOPD = __commonJS({
  "../../../node_modules/.pnpm/gopd@1.2.0/node_modules/gopd/gOPD.js"(exports, module) {
    "use strict";
    module.exports = Object.getOwnPropertyDescriptor;
  }
});

// ../../../node_modules/.pnpm/gopd@1.2.0/node_modules/gopd/index.js
var require_gopd = __commonJS({
  "../../../node_modules/.pnpm/gopd@1.2.0/node_modules/gopd/index.js"(exports, module) {
    "use strict";
    var $gOPD = require_gOPD();
    if ($gOPD) {
      try {
        $gOPD([], "length");
      } catch (e) {
        $gOPD = null;
      }
    }
    module.exports = $gOPD;
  }
});

// ../../../node_modules/.pnpm/es-define-property@1.0.1/node_modules/es-define-property/index.js
var require_es_define_property = __commonJS({
  "../../../node_modules/.pnpm/es-define-property@1.0.1/node_modules/es-define-property/index.js"(exports, module) {
    "use strict";
    var $defineProperty = Object.defineProperty || false;
    if ($defineProperty) {
      try {
        $defineProperty({}, "a", { value: 1 });
      } catch (e) {
        $defineProperty = false;
      }
    }
    module.exports = $defineProperty;
  }
});

// ../../../node_modules/.pnpm/has-symbols@1.1.0/node_modules/has-symbols/shams.js
var require_shams = __commonJS({
  "../../../node_modules/.pnpm/has-symbols@1.1.0/node_modules/has-symbols/shams.js"(exports, module) {
    "use strict";
    module.exports = function hasSymbols() {
      if (typeof Symbol !== "function" || typeof Object.getOwnPropertySymbols !== "function") {
        return false;
      }
      if (typeof Symbol.iterator === "symbol") {
        return true;
      }
      var obj = {};
      var sym = Symbol("test");
      var symObj = Object(sym);
      if (typeof sym === "string") {
        return false;
      }
      if (Object.prototype.toString.call(sym) !== "[object Symbol]") {
        return false;
      }
      if (Object.prototype.toString.call(symObj) !== "[object Symbol]") {
        return false;
      }
      var symVal = 42;
      obj[sym] = symVal;
      for (var _ in obj) {
        return false;
      }
      if (typeof Object.keys === "function" && Object.keys(obj).length !== 0) {
        return false;
      }
      if (typeof Object.getOwnPropertyNames === "function" && Object.getOwnPropertyNames(obj).length !== 0) {
        return false;
      }
      var syms = Object.getOwnPropertySymbols(obj);
      if (syms.length !== 1 || syms[0] !== sym) {
        return false;
      }
      if (!Object.prototype.propertyIsEnumerable.call(obj, sym)) {
        return false;
      }
      if (typeof Object.getOwnPropertyDescriptor === "function") {
        var descriptor = (
          /** @type {PropertyDescriptor} */
          Object.getOwnPropertyDescriptor(obj, sym)
        );
        if (descriptor.value !== symVal || descriptor.enumerable !== true) {
          return false;
        }
      }
      return true;
    };
  }
});

// ../../../node_modules/.pnpm/has-symbols@1.1.0/node_modules/has-symbols/index.js
var require_has_symbols = __commonJS({
  "../../../node_modules/.pnpm/has-symbols@1.1.0/node_modules/has-symbols/index.js"(exports, module) {
    "use strict";
    var origSymbol = typeof Symbol !== "undefined" && Symbol;
    var hasSymbolSham = require_shams();
    module.exports = function hasNativeSymbols() {
      if (typeof origSymbol !== "function") {
        return false;
      }
      if (typeof Symbol !== "function") {
        return false;
      }
      if (typeof origSymbol("foo") !== "symbol") {
        return false;
      }
      if (typeof Symbol("bar") !== "symbol") {
        return false;
      }
      return hasSymbolSham();
    };
  }
});

// ../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/Reflect.getPrototypeOf.js
var require_Reflect_getPrototypeOf = __commonJS({
  "../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/Reflect.getPrototypeOf.js"(exports, module) {
    "use strict";
    module.exports = typeof Reflect !== "undefined" && Reflect.getPrototypeOf || null;
  }
});

// ../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/Object.getPrototypeOf.js
var require_Object_getPrototypeOf = __commonJS({
  "../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/Object.getPrototypeOf.js"(exports, module) {
    "use strict";
    var $Object = require_es_object_atoms();
    module.exports = $Object.getPrototypeOf || null;
  }
});

// ../../../node_modules/.pnpm/function-bind@1.1.2/node_modules/function-bind/implementation.js
var require_implementation = __commonJS({
  "../../../node_modules/.pnpm/function-bind@1.1.2/node_modules/function-bind/implementation.js"(exports, module) {
    "use strict";
    var ERROR_MESSAGE = "Function.prototype.bind called on incompatible ";
    var toStr = Object.prototype.toString;
    var max = Math.max;
    var funcType = "[object Function]";
    var concatty = function concatty2(a, b) {
      var arr = [];
      for (var i = 0; i < a.length; i += 1) {
        arr[i] = a[i];
      }
      for (var j = 0; j < b.length; j += 1) {
        arr[j + a.length] = b[j];
      }
      return arr;
    };
    var slicy = function slicy2(arrLike, offset) {
      var arr = [];
      for (var i = offset || 0, j = 0; i < arrLike.length; i += 1, j += 1) {
        arr[j] = arrLike[i];
      }
      return arr;
    };
    var joiny = function(arr, joiner) {
      var str = "";
      for (var i = 0; i < arr.length; i += 1) {
        str += arr[i];
        if (i + 1 < arr.length) {
          str += joiner;
        }
      }
      return str;
    };
    module.exports = function bind2(that) {
      var target = this;
      if (typeof target !== "function" || toStr.apply(target) !== funcType) {
        throw new TypeError(ERROR_MESSAGE + target);
      }
      var args = slicy(arguments, 1);
      var bound;
      var binder = function() {
        if (this instanceof bound) {
          var result = target.apply(
            this,
            concatty(args, arguments)
          );
          if (Object(result) === result) {
            return result;
          }
          return this;
        }
        return target.apply(
          that,
          concatty(args, arguments)
        );
      };
      var boundLength = max(0, target.length - args.length);
      var boundArgs = [];
      for (var i = 0; i < boundLength; i++) {
        boundArgs[i] = "$" + i;
      }
      bound = Function("binder", "return function (" + joiny(boundArgs, ",") + "){ return binder.apply(this,arguments); }")(binder);
      if (target.prototype) {
        var Empty = function Empty2() {
        };
        Empty.prototype = target.prototype;
        bound.prototype = new Empty();
        Empty.prototype = null;
      }
      return bound;
    };
  }
});

// ../../../node_modules/.pnpm/function-bind@1.1.2/node_modules/function-bind/index.js
var require_function_bind = __commonJS({
  "../../../node_modules/.pnpm/function-bind@1.1.2/node_modules/function-bind/index.js"(exports, module) {
    "use strict";
    var implementation = require_implementation();
    module.exports = Function.prototype.bind || implementation;
  }
});

// ../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/functionCall.js
var require_functionCall = __commonJS({
  "../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/functionCall.js"(exports, module) {
    "use strict";
    module.exports = Function.prototype.call;
  }
});

// ../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/functionApply.js
var require_functionApply = __commonJS({
  "../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/functionApply.js"(exports, module) {
    "use strict";
    module.exports = Function.prototype.apply;
  }
});

// ../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/reflectApply.js
var require_reflectApply = __commonJS({
  "../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/reflectApply.js"(exports, module) {
    "use strict";
    module.exports = typeof Reflect !== "undefined" && Reflect && Reflect.apply;
  }
});

// ../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/actualApply.js
var require_actualApply = __commonJS({
  "../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/actualApply.js"(exports, module) {
    "use strict";
    var bind2 = require_function_bind();
    var $apply = require_functionApply();
    var $call = require_functionCall();
    var $reflectApply = require_reflectApply();
    module.exports = $reflectApply || bind2.call($call, $apply);
  }
});

// ../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/index.js
var require_call_bind_apply_helpers = __commonJS({
  "../../../node_modules/.pnpm/call-bind-apply-helpers@1.0.2/node_modules/call-bind-apply-helpers/index.js"(exports, module) {
    "use strict";
    var bind2 = require_function_bind();
    var $TypeError = require_type();
    var $call = require_functionCall();
    var $actualApply = require_actualApply();
    module.exports = function callBindBasic(args) {
      if (args.length < 1 || typeof args[0] !== "function") {
        throw new $TypeError("a function is required");
      }
      return $actualApply(bind2, $call, args);
    };
  }
});

// ../../../node_modules/.pnpm/dunder-proto@1.0.1/node_modules/dunder-proto/get.js
var require_get = __commonJS({
  "../../../node_modules/.pnpm/dunder-proto@1.0.1/node_modules/dunder-proto/get.js"(exports, module) {
    "use strict";
    var callBind = require_call_bind_apply_helpers();
    var gOPD = require_gopd();
    var hasProtoAccessor;
    try {
      hasProtoAccessor = /** @type {{ __proto__?: typeof Array.prototype }} */
      [].__proto__ === Array.prototype;
    } catch (e) {
      if (!e || typeof e !== "object" || !("code" in e) || e.code !== "ERR_PROTO_ACCESS") {
        throw e;
      }
    }
    var desc = !!hasProtoAccessor && gOPD && gOPD(
      Object.prototype,
      /** @type {keyof typeof Object.prototype} */
      "__proto__"
    );
    var $Object = Object;
    var $getPrototypeOf = $Object.getPrototypeOf;
    module.exports = desc && typeof desc.get === "function" ? callBind([desc.get]) : typeof $getPrototypeOf === "function" ? (
      /** @type {import('./get')} */
      function getDunder(value) {
        return $getPrototypeOf(value == null ? value : $Object(value));
      }
    ) : false;
  }
});

// ../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/index.js
var require_get_proto = __commonJS({
  "../../../node_modules/.pnpm/get-proto@1.0.1/node_modules/get-proto/index.js"(exports, module) {
    "use strict";
    var reflectGetProto = require_Reflect_getPrototypeOf();
    var originalGetProto = require_Object_getPrototypeOf();
    var getDunderProto = require_get();
    module.exports = reflectGetProto ? function getProto(O) {
      return reflectGetProto(O);
    } : originalGetProto ? function getProto(O) {
      if (!O || typeof O !== "object" && typeof O !== "function") {
        throw new TypeError("getProto: not an object");
      }
      return originalGetProto(O);
    } : getDunderProto ? function getProto(O) {
      return getDunderProto(O);
    } : null;
  }
});

// ../../../node_modules/.pnpm/hasown@2.0.4/node_modules/hasown/index.js
var require_hasown = __commonJS({
  "../../../node_modules/.pnpm/hasown@2.0.4/node_modules/hasown/index.js"(exports, module) {
    "use strict";
    var call = Function.prototype.call;
    var $hasOwn = Object.prototype.hasOwnProperty;
    var bind2 = require_function_bind();
    module.exports = bind2.call(call, $hasOwn);
  }
});

// ../../../node_modules/.pnpm/get-intrinsic@1.3.0/node_modules/get-intrinsic/index.js
var require_get_intrinsic = __commonJS({
  "../../../node_modules/.pnpm/get-intrinsic@1.3.0/node_modules/get-intrinsic/index.js"(exports, module) {
    "use strict";
    var undefined2;
    var $Object = require_es_object_atoms();
    var $Error = require_es_errors();
    var $EvalError = require_eval();
    var $RangeError = require_range();
    var $ReferenceError = require_ref();
    var $SyntaxError = require_syntax();
    var $TypeError = require_type();
    var $URIError = require_uri();
    var abs = require_abs();
    var floor = require_floor();
    var max = require_max();
    var min = require_min();
    var pow = require_pow();
    var round = require_round();
    var sign = require_sign();
    var $Function = Function;
    var getEvalledConstructor = function(expressionSyntax) {
      try {
        return $Function('"use strict"; return (' + expressionSyntax + ").constructor;")();
      } catch (e) {
      }
    };
    var $gOPD = require_gopd();
    var $defineProperty = require_es_define_property();
    var throwTypeError = function() {
      throw new $TypeError();
    };
    var ThrowTypeError = $gOPD ? function() {
      try {
        arguments.callee;
        return throwTypeError;
      } catch (calleeThrows) {
        try {
          return $gOPD(arguments, "callee").get;
        } catch (gOPDthrows) {
          return throwTypeError;
        }
      }
    }() : throwTypeError;
    var hasSymbols = require_has_symbols()();
    var getProto = require_get_proto();
    var $ObjectGPO = require_Object_getPrototypeOf();
    var $ReflectGPO = require_Reflect_getPrototypeOf();
    var $apply = require_functionApply();
    var $call = require_functionCall();
    var needsEval = {};
    var TypedArray = typeof Uint8Array === "undefined" || !getProto ? undefined2 : getProto(Uint8Array);
    var INTRINSICS = {
      __proto__: null,
      "%AggregateError%": typeof AggregateError === "undefined" ? undefined2 : AggregateError,
      "%Array%": Array,
      "%ArrayBuffer%": typeof ArrayBuffer === "undefined" ? undefined2 : ArrayBuffer,
      "%ArrayIteratorPrototype%": hasSymbols && getProto ? getProto([][Symbol.iterator]()) : undefined2,
      "%AsyncFromSyncIteratorPrototype%": undefined2,
      "%AsyncFunction%": needsEval,
      "%AsyncGenerator%": needsEval,
      "%AsyncGeneratorFunction%": needsEval,
      "%AsyncIteratorPrototype%": needsEval,
      "%Atomics%": typeof Atomics === "undefined" ? undefined2 : Atomics,
      "%BigInt%": typeof BigInt === "undefined" ? undefined2 : BigInt,
      "%BigInt64Array%": typeof BigInt64Array === "undefined" ? undefined2 : BigInt64Array,
      "%BigUint64Array%": typeof BigUint64Array === "undefined" ? undefined2 : BigUint64Array,
      "%Boolean%": Boolean,
      "%DataView%": typeof DataView === "undefined" ? undefined2 : DataView,
      "%Date%": Date,
      "%decodeURI%": decodeURI,
      "%decodeURIComponent%": decodeURIComponent,
      "%encodeURI%": encodeURI,
      "%encodeURIComponent%": encodeURIComponent,
      "%Error%": $Error,
      "%eval%": eval,
      // eslint-disable-line no-eval
      "%EvalError%": $EvalError,
      "%Float16Array%": typeof Float16Array === "undefined" ? undefined2 : Float16Array,
      "%Float32Array%": typeof Float32Array === "undefined" ? undefined2 : Float32Array,
      "%Float64Array%": typeof Float64Array === "undefined" ? undefined2 : Float64Array,
      "%FinalizationRegistry%": typeof FinalizationRegistry === "undefined" ? undefined2 : FinalizationRegistry,
      "%Function%": $Function,
      "%GeneratorFunction%": needsEval,
      "%Int8Array%": typeof Int8Array === "undefined" ? undefined2 : Int8Array,
      "%Int16Array%": typeof Int16Array === "undefined" ? undefined2 : Int16Array,
      "%Int32Array%": typeof Int32Array === "undefined" ? undefined2 : Int32Array,
      "%isFinite%": isFinite,
      "%isNaN%": isNaN,
      "%IteratorPrototype%": hasSymbols && getProto ? getProto(getProto([][Symbol.iterator]())) : undefined2,
      "%JSON%": typeof JSON === "object" ? JSON : undefined2,
      "%Map%": typeof Map === "undefined" ? undefined2 : Map,
      "%MapIteratorPrototype%": typeof Map === "undefined" || !hasSymbols || !getProto ? undefined2 : getProto((/* @__PURE__ */ new Map())[Symbol.iterator]()),
      "%Math%": Math,
      "%Number%": Number,
      "%Object%": $Object,
      "%Object.getOwnPropertyDescriptor%": $gOPD,
      "%parseFloat%": parseFloat,
      "%parseInt%": parseInt,
      "%Promise%": typeof Promise === "undefined" ? undefined2 : Promise,
      "%Proxy%": typeof Proxy === "undefined" ? undefined2 : Proxy,
      "%RangeError%": $RangeError,
      "%ReferenceError%": $ReferenceError,
      "%Reflect%": typeof Reflect === "undefined" ? undefined2 : Reflect,
      "%RegExp%": RegExp,
      "%Set%": typeof Set === "undefined" ? undefined2 : Set,
      "%SetIteratorPrototype%": typeof Set === "undefined" || !hasSymbols || !getProto ? undefined2 : getProto((/* @__PURE__ */ new Set())[Symbol.iterator]()),
      "%SharedArrayBuffer%": typeof SharedArrayBuffer === "undefined" ? undefined2 : SharedArrayBuffer,
      "%String%": String,
      "%StringIteratorPrototype%": hasSymbols && getProto ? getProto(""[Symbol.iterator]()) : undefined2,
      "%Symbol%": hasSymbols ? Symbol : undefined2,
      "%SyntaxError%": $SyntaxError,
      "%ThrowTypeError%": ThrowTypeError,
      "%TypedArray%": TypedArray,
      "%TypeError%": $TypeError,
      "%Uint8Array%": typeof Uint8Array === "undefined" ? undefined2 : Uint8Array,
      "%Uint8ClampedArray%": typeof Uint8ClampedArray === "undefined" ? undefined2 : Uint8ClampedArray,
      "%Uint16Array%": typeof Uint16Array === "undefined" ? undefined2 : Uint16Array,
      "%Uint32Array%": typeof Uint32Array === "undefined" ? undefined2 : Uint32Array,
      "%URIError%": $URIError,
      "%WeakMap%": typeof WeakMap === "undefined" ? undefined2 : WeakMap,
      "%WeakRef%": typeof WeakRef === "undefined" ? undefined2 : WeakRef,
      "%WeakSet%": typeof WeakSet === "undefined" ? undefined2 : WeakSet,
      "%Function.prototype.call%": $call,
      "%Function.prototype.apply%": $apply,
      "%Object.defineProperty%": $defineProperty,
      "%Object.getPrototypeOf%": $ObjectGPO,
      "%Math.abs%": abs,
      "%Math.floor%": floor,
      "%Math.max%": max,
      "%Math.min%": min,
      "%Math.pow%": pow,
      "%Math.round%": round,
      "%Math.sign%": sign,
      "%Reflect.getPrototypeOf%": $ReflectGPO
    };
    if (getProto) {
      try {
        null.error;
      } catch (e) {
        errorProto = getProto(getProto(e));
        INTRINSICS["%Error.prototype%"] = errorProto;
      }
    }
    var errorProto;
    var doEval = function doEval2(name) {
      var value;
      if (name === "%AsyncFunction%") {
        value = getEvalledConstructor("async function () {}");
      } else if (name === "%GeneratorFunction%") {
        value = getEvalledConstructor("function* () {}");
      } else if (name === "%AsyncGeneratorFunction%") {
        value = getEvalledConstructor("async function* () {}");
      } else if (name === "%AsyncGenerator%") {
        var fn = doEval2("%AsyncGeneratorFunction%");
        if (fn) {
          value = fn.prototype;
        }
      } else if (name === "%AsyncIteratorPrototype%") {
        var gen = doEval2("%AsyncGenerator%");
        if (gen && getProto) {
          value = getProto(gen.prototype);
        }
      }
      INTRINSICS[name] = value;
      return value;
    };
    var LEGACY_ALIASES = {
      __proto__: null,
      "%ArrayBufferPrototype%": ["ArrayBuffer", "prototype"],
      "%ArrayPrototype%": ["Array", "prototype"],
      "%ArrayProto_entries%": ["Array", "prototype", "entries"],
      "%ArrayProto_forEach%": ["Array", "prototype", "forEach"],
      "%ArrayProto_keys%": ["Array", "prototype", "keys"],
      "%ArrayProto_values%": ["Array", "prototype", "values"],
      "%AsyncFunctionPrototype%": ["AsyncFunction", "prototype"],
      "%AsyncGenerator%": ["AsyncGeneratorFunction", "prototype"],
      "%AsyncGeneratorPrototype%": ["AsyncGeneratorFunction", "prototype", "prototype"],
      "%BooleanPrototype%": ["Boolean", "prototype"],
      "%DataViewPrototype%": ["DataView", "prototype"],
      "%DatePrototype%": ["Date", "prototype"],
      "%ErrorPrototype%": ["Error", "prototype"],
      "%EvalErrorPrototype%": ["EvalError", "prototype"],
      "%Float32ArrayPrototype%": ["Float32Array", "prototype"],
      "%Float64ArrayPrototype%": ["Float64Array", "prototype"],
      "%FunctionPrototype%": ["Function", "prototype"],
      "%Generator%": ["GeneratorFunction", "prototype"],
      "%GeneratorPrototype%": ["GeneratorFunction", "prototype", "prototype"],
      "%Int8ArrayPrototype%": ["Int8Array", "prototype"],
      "%Int16ArrayPrototype%": ["Int16Array", "prototype"],
      "%Int32ArrayPrototype%": ["Int32Array", "prototype"],
      "%JSONParse%": ["JSON", "parse"],
      "%JSONStringify%": ["JSON", "stringify"],
      "%MapPrototype%": ["Map", "prototype"],
      "%NumberPrototype%": ["Number", "prototype"],
      "%ObjectPrototype%": ["Object", "prototype"],
      "%ObjProto_toString%": ["Object", "prototype", "toString"],
      "%ObjProto_valueOf%": ["Object", "prototype", "valueOf"],
      "%PromisePrototype%": ["Promise", "prototype"],
      "%PromiseProto_then%": ["Promise", "prototype", "then"],
      "%Promise_all%": ["Promise", "all"],
      "%Promise_reject%": ["Promise", "reject"],
      "%Promise_resolve%": ["Promise", "resolve"],
      "%RangeErrorPrototype%": ["RangeError", "prototype"],
      "%ReferenceErrorPrototype%": ["ReferenceError", "prototype"],
      "%RegExpPrototype%": ["RegExp", "prototype"],
      "%SetPrototype%": ["Set", "prototype"],
      "%SharedArrayBufferPrototype%": ["SharedArrayBuffer", "prototype"],
      "%StringPrototype%": ["String", "prototype"],
      "%SymbolPrototype%": ["Symbol", "prototype"],
      "%SyntaxErrorPrototype%": ["SyntaxError", "prototype"],
      "%TypedArrayPrototype%": ["TypedArray", "prototype"],
      "%TypeErrorPrototype%": ["TypeError", "prototype"],
      "%Uint8ArrayPrototype%": ["Uint8Array", "prototype"],
      "%Uint8ClampedArrayPrototype%": ["Uint8ClampedArray", "prototype"],
      "%Uint16ArrayPrototype%": ["Uint16Array", "prototype"],
      "%Uint32ArrayPrototype%": ["Uint32Array", "prototype"],
      "%URIErrorPrototype%": ["URIError", "prototype"],
      "%WeakMapPrototype%": ["WeakMap", "prototype"],
      "%WeakSetPrototype%": ["WeakSet", "prototype"]
    };
    var bind2 = require_function_bind();
    var hasOwn = require_hasown();
    var $concat = bind2.call($call, Array.prototype.concat);
    var $spliceApply = bind2.call($apply, Array.prototype.splice);
    var $replace = bind2.call($call, String.prototype.replace);
    var $strSlice = bind2.call($call, String.prototype.slice);
    var $exec = bind2.call($call, RegExp.prototype.exec);
    var rePropName = /[^%.[\]]+|\[(?:(-?\d+(?:\.\d+)?)|(["'])((?:(?!\2)[^\\]|\\.)*?)\2)\]|(?=(?:\.|\[\])(?:\.|\[\]|%$))/g;
    var reEscapeChar = /\\(\\)?/g;
    var stringToPath = function stringToPath2(string) {
      var first = $strSlice(string, 0, 1);
      var last = $strSlice(string, -1);
      if (first === "%" && last !== "%") {
        throw new $SyntaxError("invalid intrinsic syntax, expected closing `%`");
      } else if (last === "%" && first !== "%") {
        throw new $SyntaxError("invalid intrinsic syntax, expected opening `%`");
      }
      var result = [];
      $replace(string, rePropName, function(match, number, quote, subString) {
        result[result.length] = quote ? $replace(subString, reEscapeChar, "$1") : number || match;
      });
      return result;
    };
    var getBaseIntrinsic = function getBaseIntrinsic2(name, allowMissing) {
      var intrinsicName = name;
      var alias;
      if (hasOwn(LEGACY_ALIASES, intrinsicName)) {
        alias = LEGACY_ALIASES[intrinsicName];
        intrinsicName = "%" + alias[0] + "%";
      }
      if (hasOwn(INTRINSICS, intrinsicName)) {
        var value = INTRINSICS[intrinsicName];
        if (value === needsEval) {
          value = doEval(intrinsicName);
        }
        if (typeof value === "undefined" && !allowMissing) {
          throw new $TypeError("intrinsic " + name + " exists, but is not available. Please file an issue!");
        }
        return {
          alias,
          name: intrinsicName,
          value
        };
      }
      throw new $SyntaxError("intrinsic " + name + " does not exist!");
    };
    module.exports = function GetIntrinsic(name, allowMissing) {
      if (typeof name !== "string" || name.length === 0) {
        throw new $TypeError("intrinsic name must be a non-empty string");
      }
      if (arguments.length > 1 && typeof allowMissing !== "boolean") {
        throw new $TypeError('"allowMissing" argument must be a boolean');
      }
      if ($exec(/^%?[^%]*%?$/, name) === null) {
        throw new $SyntaxError("`%` may not be present anywhere but at the beginning and end of the intrinsic name");
      }
      var parts = stringToPath(name);
      var intrinsicBaseName = parts.length > 0 ? parts[0] : "";
      var intrinsic = getBaseIntrinsic("%" + intrinsicBaseName + "%", allowMissing);
      var intrinsicRealName = intrinsic.name;
      var value = intrinsic.value;
      var skipFurtherCaching = false;
      var alias = intrinsic.alias;
      if (alias) {
        intrinsicBaseName = alias[0];
        $spliceApply(parts, $concat([0, 1], alias));
      }
      for (var i = 1, isOwn = true; i < parts.length; i += 1) {
        var part = parts[i];
        var first = $strSlice(part, 0, 1);
        var last = $strSlice(part, -1);
        if ((first === '"' || first === "'" || first === "`" || (last === '"' || last === "'" || last === "`")) && first !== last) {
          throw new $SyntaxError("property names with quotes must have matching quotes");
        }
        if (part === "constructor" || !isOwn) {
          skipFurtherCaching = true;
        }
        intrinsicBaseName += "." + part;
        intrinsicRealName = "%" + intrinsicBaseName + "%";
        if (hasOwn(INTRINSICS, intrinsicRealName)) {
          value = INTRINSICS[intrinsicRealName];
        } else if (value != null) {
          if (!(part in value)) {
            if (!allowMissing) {
              throw new $TypeError("base intrinsic for " + name + " exists, but the property is not available.");
            }
            return void undefined2;
          }
          if ($gOPD && i + 1 >= parts.length) {
            var desc = $gOPD(value, part);
            isOwn = !!desc;
            if (isOwn && "get" in desc && !("originalValue" in desc.get)) {
              value = desc.get;
            } else {
              value = value[part];
            }
          } else {
            isOwn = hasOwn(value, part);
            value = value[part];
          }
          if (isOwn && !skipFurtherCaching) {
            INTRINSICS[intrinsicRealName] = value;
          }
        }
      }
      return value;
    };
  }
});

// ../../../node_modules/.pnpm/has-tostringtag@1.0.2/node_modules/has-tostringtag/shams.js
var require_shams2 = __commonJS({
  "../../../node_modules/.pnpm/has-tostringtag@1.0.2/node_modules/has-tostringtag/shams.js"(exports, module) {
    "use strict";
    var hasSymbols = require_shams();
    module.exports = function hasToStringTagShams() {
      return hasSymbols() && !!Symbol.toStringTag;
    };
  }
});

// ../../../node_modules/.pnpm/es-set-tostringtag@2.1.0/node_modules/es-set-tostringtag/index.js
var require_es_set_tostringtag = __commonJS({
  "../../../node_modules/.pnpm/es-set-tostringtag@2.1.0/node_modules/es-set-tostringtag/index.js"(exports, module) {
    "use strict";
    var GetIntrinsic = require_get_intrinsic();
    var $defineProperty = GetIntrinsic("%Object.defineProperty%", true);
    var hasToStringTag = require_shams2()();
    var hasOwn = require_hasown();
    var $TypeError = require_type();
    var toStringTag2 = hasToStringTag ? Symbol.toStringTag : null;
    module.exports = function setToStringTag(object, value) {
      var overrideIfSet = arguments.length > 2 && !!arguments[2] && arguments[2].force;
      var nonConfigurable = arguments.length > 2 && !!arguments[2] && arguments[2].nonConfigurable;
      if (typeof overrideIfSet !== "undefined" && typeof overrideIfSet !== "boolean" || typeof nonConfigurable !== "undefined" && typeof nonConfigurable !== "boolean") {
        throw new $TypeError("if provided, the `overrideIfSet` and `nonConfigurable` options must be booleans");
      }
      if (toStringTag2 && (overrideIfSet || !hasOwn(object, toStringTag2))) {
        if ($defineProperty) {
          $defineProperty(object, toStringTag2, {
            configurable: !nonConfigurable,
            enumerable: false,
            value,
            writable: false
          });
        } else {
          object[toStringTag2] = value;
        }
      }
    };
  }
});

// ../../../node_modules/.pnpm/form-data@4.0.6/node_modules/form-data/lib/populate.js
var require_populate = __commonJS({
  "../../../node_modules/.pnpm/form-data@4.0.6/node_modules/form-data/lib/populate.js"(exports, module) {
    "use strict";
    module.exports = function(dst, src) {
      Object.keys(src).forEach(function(prop) {
        dst[prop] = dst[prop] || src[prop];
      });
      return dst;
    };
  }
});

// ../../../node_modules/.pnpm/form-data@4.0.6/node_modules/form-data/lib/form_data.js
var require_form_data = __commonJS({
  "../../../node_modules/.pnpm/form-data@4.0.6/node_modules/form-data/lib/form_data.js"(exports, module) {
    "use strict";
    var CombinedStream = require_combined_stream();
    var util4 = __require("util");
    var path = __require("path");
    var http3 = __require("http");
    var https2 = __require("https");
    var parseUrl2 = __require("url").parse;
    var fs = __require("fs");
    var Stream = __require("stream").Stream;
    var crypto3 = __require("crypto");
    var mime = require_mime_types();
    var asynckit = require_asynckit();
    var setToStringTag = require_es_set_tostringtag();
    var hasOwn = require_hasown();
    var populate = require_populate();
    function escapeHeaderParam(str) {
      return String(str).replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
    }
    function FormData3(options) {
      if (!(this instanceof FormData3)) {
        return new FormData3(options);
      }
      this._overheadLength = 0;
      this._valueLength = 0;
      this._valuesToMeasure = [];
      CombinedStream.call(this);
      options = options || {};
      for (var option in options) {
        this[option] = options[option];
      }
    }
    util4.inherits(FormData3, CombinedStream);
    FormData3.LINE_BREAK = "\r\n";
    FormData3.DEFAULT_CONTENT_TYPE = "application/octet-stream";
    FormData3.prototype.append = function(field, value, options) {
      options = options || {};
      if (typeof options === "string") {
        options = { filename: options };
      }
      var append2 = CombinedStream.prototype.append.bind(this);
      if (typeof value === "number" || value == null) {
        value = String(value);
      }
      if (Array.isArray(value)) {
        this._error(new Error("Arrays are not supported."));
        return;
      }
      var header = this._multiPartHeader(field, value, options);
      var footer = this._multiPartFooter();
      append2(header);
      append2(value);
      append2(footer);
      this._trackLength(header, value, options);
    };
    FormData3.prototype._trackLength = function(header, value, options) {
      var valueLength = 0;
      if (options.knownLength != null) {
        valueLength += Number(options.knownLength);
      } else if (Buffer.isBuffer(value)) {
        valueLength = value.length;
      } else if (typeof value === "string") {
        valueLength = Buffer.byteLength(value);
      }
      this._valueLength += valueLength;
      this._overheadLength += Buffer.byteLength(header) + FormData3.LINE_BREAK.length;
      if (!value || !value.path && !(value.readable && hasOwn(value, "httpVersion")) && !(value instanceof Stream)) {
        return;
      }
      if (!options.knownLength) {
        this._valuesToMeasure.push(value);
      }
    };
    FormData3.prototype._lengthRetriever = function(value, callback) {
      if (hasOwn(value, "fd")) {
        if (value.end != void 0 && value.end != Infinity && value.start != void 0) {
          callback(null, value.end + 1 - (value.start ? value.start : 0));
        } else {
          fs.stat(value.path, function(err, stat) {
            if (err) {
              callback(err);
              return;
            }
            var fileSize = stat.size - (value.start ? value.start : 0);
            callback(null, fileSize);
          });
        }
      } else if (hasOwn(value, "httpVersion")) {
        callback(null, Number(value.headers["content-length"]));
      } else if (hasOwn(value, "httpModule")) {
        value.on("response", function(response) {
          value.pause();
          callback(null, Number(response.headers["content-length"]));
        });
        value.resume();
      } else {
        callback("Unknown stream");
      }
    };
    FormData3.prototype._multiPartHeader = function(field, value, options) {
      if (typeof options.header === "string") {
        return options.header;
      }
      var contentDisposition = this._getContentDisposition(value, options);
      var contentType = this._getContentType(value, options);
      var contents = "";
      var headers = {
        // add custom disposition as third element or keep it two elements if not
        "Content-Disposition": ["form-data", 'name="' + escapeHeaderParam(field) + '"'].concat(contentDisposition || []),
        // if no content type. allow it to be empty array
        "Content-Type": [].concat(contentType || [])
      };
      if (typeof options.header === "object") {
        populate(headers, options.header);
      }
      var header;
      for (var prop in headers) {
        if (hasOwn(headers, prop)) {
          header = headers[prop];
          if (header == null) {
            continue;
          }
          if (!Array.isArray(header)) {
            header = [header];
          }
          if (header.length) {
            contents += prop + ": " + header.join("; ") + FormData3.LINE_BREAK;
          }
        }
      }
      return "--" + this.getBoundary() + FormData3.LINE_BREAK + contents + FormData3.LINE_BREAK;
    };
    FormData3.prototype._getContentDisposition = function(value, options) {
      var filename;
      if (typeof options.filepath === "string") {
        filename = path.normalize(options.filepath).replace(/\\/g, "/");
      } else if (options.filename || value && (value.name || value.path)) {
        filename = path.basename(options.filename || value && (value.name || value.path));
      } else if (value && value.readable && hasOwn(value, "httpVersion")) {
        filename = path.basename(value.client._httpMessage.path || "");
      }
      if (filename) {
        return 'filename="' + escapeHeaderParam(filename) + '"';
      }
    };
    FormData3.prototype._getContentType = function(value, options) {
      var contentType = options.contentType;
      if (!contentType && value && value.name) {
        contentType = mime.lookup(value.name);
      }
      if (!contentType && value && value.path) {
        contentType = mime.lookup(value.path);
      }
      if (!contentType && value && value.readable && hasOwn(value, "httpVersion")) {
        contentType = value.headers["content-type"];
      }
      if (!contentType && (options.filepath || options.filename)) {
        contentType = mime.lookup(options.filepath || options.filename);
      }
      if (!contentType && value && typeof value === "object") {
        contentType = FormData3.DEFAULT_CONTENT_TYPE;
      }
      return contentType;
    };
    FormData3.prototype._multiPartFooter = function() {
      return function(next) {
        var footer = FormData3.LINE_BREAK;
        var lastPart = this._streams.length === 0;
        if (lastPart) {
          footer += this._lastBoundary();
        }
        next(footer);
      }.bind(this);
    };
    FormData3.prototype._lastBoundary = function() {
      return "--" + this.getBoundary() + "--" + FormData3.LINE_BREAK;
    };
    FormData3.prototype.getHeaders = function(userHeaders) {
      var header;
      var formHeaders = {
        "content-type": "multipart/form-data; boundary=" + this.getBoundary()
      };
      for (header in userHeaders) {
        if (hasOwn(userHeaders, header)) {
          formHeaders[header.toLowerCase()] = userHeaders[header];
        }
      }
      return formHeaders;
    };
    FormData3.prototype.setBoundary = function(boundary) {
      if (typeof boundary !== "string") {
        throw new TypeError("FormData boundary must be a string");
      }
      this._boundary = boundary;
    };
    FormData3.prototype.getBoundary = function() {
      if (!this._boundary) {
        this._generateBoundary();
      }
      return this._boundary;
    };
    FormData3.prototype.getBuffer = function() {
      var dataBuffer = new Buffer.alloc(0);
      var boundary = this.getBoundary();
      for (var i = 0, len = this._streams.length; i < len; i++) {
        if (typeof this._streams[i] !== "function") {
          if (Buffer.isBuffer(this._streams[i])) {
            dataBuffer = Buffer.concat([dataBuffer, this._streams[i]]);
          } else {
            dataBuffer = Buffer.concat([dataBuffer, Buffer.from(this._streams[i])]);
          }
          if (typeof this._streams[i] !== "string" || this._streams[i].substring(2, boundary.length + 2) !== boundary) {
            dataBuffer = Buffer.concat([dataBuffer, Buffer.from(FormData3.LINE_BREAK)]);
          }
        }
      }
      return Buffer.concat([dataBuffer, Buffer.from(this._lastBoundary())]);
    };
    FormData3.prototype._generateBoundary = function() {
      this._boundary = "--------------------------" + crypto3.randomBytes(12).toString("hex");
    };
    FormData3.prototype.getLengthSync = function() {
      var knownLength = this._overheadLength + this._valueLength;
      if (this._streams.length) {
        knownLength += this._lastBoundary().length;
      }
      if (!this.hasKnownLength()) {
        this._error(new Error("Cannot calculate proper length in synchronous way."));
      }
      return knownLength;
    };
    FormData3.prototype.hasKnownLength = function() {
      var hasKnownLength = true;
      if (this._valuesToMeasure.length) {
        hasKnownLength = false;
      }
      return hasKnownLength;
    };
    FormData3.prototype.getLength = function(cb) {
      var knownLength = this._overheadLength + this._valueLength;
      if (this._streams.length) {
        knownLength += this._lastBoundary().length;
      }
      if (!this._valuesToMeasure.length) {
        process.nextTick(cb.bind(this, null, knownLength));
        return;
      }
      asynckit.parallel(this._valuesToMeasure, this._lengthRetriever, function(err, values) {
        if (err) {
          cb(err);
          return;
        }
        values.forEach(function(length) {
          knownLength += length;
        });
        cb(null, knownLength);
      });
    };
    FormData3.prototype.submit = function(params, cb) {
      var request;
      var options;
      var defaults2 = { method: "post" };
      if (typeof params === "string") {
        params = parseUrl2(params);
        options = populate({
          port: params.port,
          path: params.pathname,
          host: params.hostname,
          protocol: params.protocol
        }, defaults2);
      } else {
        options = populate(params, defaults2);
        if (!options.port) {
          options.port = options.protocol === "https:" ? 443 : 80;
        }
      }
      options.headers = this.getHeaders(params.headers);
      if (options.protocol === "https:") {
        request = https2.request(options);
      } else {
        request = http3.request(options);
      }
      this.getLength(function(err, length) {
        if (err && err !== "Unknown stream") {
          this._error(err);
          return;
        }
        if (length) {
          request.setHeader("Content-Length", length);
        }
        this.pipe(request);
        if (cb) {
          var onResponse;
          var callback = function(error, responce) {
            request.removeListener("error", callback);
            request.removeListener("response", onResponse);
            return cb.call(this, error, responce);
          };
          onResponse = callback.bind(this, null);
          request.on("error", callback);
          request.on("response", onResponse);
        }
      }.bind(this));
      return request;
    };
    FormData3.prototype._error = function(err) {
      if (!this.error) {
        this.error = err;
        this.pause();
        this.emit("error", err);
      }
    };
    FormData3.prototype.toString = function() {
      return "[object FormData]";
    };
    setToStringTag(FormData3.prototype, "FormData");
    module.exports = FormData3;
  }
});

// ../../../node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js
var require_ms = __commonJS({
  "../../../node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js"(exports, module) {
    var s = 1e3;
    var m = s * 60;
    var h = m * 60;
    var d = h * 24;
    var w = d * 7;
    var y = d * 365.25;
    module.exports = function(val, options) {
      options = options || {};
      var type = typeof val;
      if (type === "string" && val.length > 0) {
        return parse(val);
      } else if (type === "number" && isFinite(val)) {
        return options.long ? fmtLong(val) : fmtShort(val);
      }
      throw new Error(
        "val is not a non-empty string or a valid number. val=" + JSON.stringify(val)
      );
    };
    function parse(str) {
      str = String(str);
      if (str.length > 100) {
        return;
      }
      var match = /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(
        str
      );
      if (!match) {
        return;
      }
      var n = parseFloat(match[1]);
      var type = (match[2] || "ms").toLowerCase();
      switch (type) {
        case "years":
        case "year":
        case "yrs":
        case "yr":
        case "y":
          return n * y;
        case "weeks":
        case "week":
        case "w":
          return n * w;
        case "days":
        case "day":
        case "d":
          return n * d;
        case "hours":
        case "hour":
        case "hrs":
        case "hr":
        case "h":
          return n * h;
        case "minutes":
        case "minute":
        case "mins":
        case "min":
        case "m":
          return n * m;
        case "seconds":
        case "second":
        case "secs":
        case "sec":
        case "s":
          return n * s;
        case "milliseconds":
        case "millisecond":
        case "msecs":
        case "msec":
        case "ms":
          return n;
        default:
          return void 0;
      }
    }
    function fmtShort(ms) {
      var msAbs = Math.abs(ms);
      if (msAbs >= d) {
        return Math.round(ms / d) + "d";
      }
      if (msAbs >= h) {
        return Math.round(ms / h) + "h";
      }
      if (msAbs >= m) {
        return Math.round(ms / m) + "m";
      }
      if (msAbs >= s) {
        return Math.round(ms / s) + "s";
      }
      return ms + "ms";
    }
    function fmtLong(ms) {
      var msAbs = Math.abs(ms);
      if (msAbs >= d) {
        return plural(ms, msAbs, d, "day");
      }
      if (msAbs >= h) {
        return plural(ms, msAbs, h, "hour");
      }
      if (msAbs >= m) {
        return plural(ms, msAbs, m, "minute");
      }
      if (msAbs >= s) {
        return plural(ms, msAbs, s, "second");
      }
      return ms + " ms";
    }
    function plural(ms, msAbs, n, name) {
      var isPlural = msAbs >= n * 1.5;
      return Math.round(ms / n) + " " + name + (isPlural ? "s" : "");
    }
  }
});

// ../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/common.js
var require_common = __commonJS({
  "../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/common.js"(exports, module) {
    function setup(env) {
      createDebug.debug = createDebug;
      createDebug.default = createDebug;
      createDebug.coerce = coerce;
      createDebug.disable = disable;
      createDebug.enable = enable;
      createDebug.enabled = enabled;
      createDebug.humanize = require_ms();
      createDebug.destroy = destroy;
      Object.keys(env).forEach((key) => {
        createDebug[key] = env[key];
      });
      createDebug.names = [];
      createDebug.skips = [];
      createDebug.formatters = {};
      function selectColor(namespace) {
        let hash = 0;
        for (let i = 0; i < namespace.length; i++) {
          hash = (hash << 5) - hash + namespace.charCodeAt(i);
          hash |= 0;
        }
        return createDebug.colors[Math.abs(hash) % createDebug.colors.length];
      }
      createDebug.selectColor = selectColor;
      function createDebug(namespace) {
        let prevTime;
        let enableOverride = null;
        let namespacesCache;
        let enabledCache;
        function debug(...args) {
          if (!debug.enabled) {
            return;
          }
          const self2 = debug;
          const curr = Number(/* @__PURE__ */ new Date());
          const ms = curr - (prevTime || curr);
          self2.diff = ms;
          self2.prev = prevTime;
          self2.curr = curr;
          prevTime = curr;
          args[0] = createDebug.coerce(args[0]);
          if (typeof args[0] !== "string") {
            args.unshift("%O");
          }
          let index2 = 0;
          args[0] = args[0].replace(/%([a-zA-Z%])/g, (match, format) => {
            if (match === "%%") {
              return "%";
            }
            index2++;
            const formatter = createDebug.formatters[format];
            if (typeof formatter === "function") {
              const val = args[index2];
              match = formatter.call(self2, val);
              args.splice(index2, 1);
              index2--;
            }
            return match;
          });
          createDebug.formatArgs.call(self2, args);
          const logFn = self2.log || createDebug.log;
          logFn.apply(self2, args);
        }
        debug.namespace = namespace;
        debug.useColors = createDebug.useColors();
        debug.color = createDebug.selectColor(namespace);
        debug.extend = extend2;
        debug.destroy = createDebug.destroy;
        Object.defineProperty(debug, "enabled", {
          enumerable: true,
          configurable: false,
          get: () => {
            if (enableOverride !== null) {
              return enableOverride;
            }
            if (namespacesCache !== createDebug.namespaces) {
              namespacesCache = createDebug.namespaces;
              enabledCache = createDebug.enabled(namespace);
            }
            return enabledCache;
          },
          set: (v) => {
            enableOverride = v;
          }
        });
        if (typeof createDebug.init === "function") {
          createDebug.init(debug);
        }
        return debug;
      }
      function extend2(namespace, delimiter) {
        const newDebug = createDebug(this.namespace + (typeof delimiter === "undefined" ? ":" : delimiter) + namespace);
        newDebug.log = this.log;
        return newDebug;
      }
      function enable(namespaces) {
        createDebug.save(namespaces);
        createDebug.namespaces = namespaces;
        createDebug.names = [];
        createDebug.skips = [];
        const split = (typeof namespaces === "string" ? namespaces : "").trim().replace(/\s+/g, ",").split(",").filter(Boolean);
        for (const ns of split) {
          if (ns[0] === "-") {
            createDebug.skips.push(ns.slice(1));
          } else {
            createDebug.names.push(ns);
          }
        }
      }
      function matchesTemplate(search, template) {
        let searchIndex = 0;
        let templateIndex = 0;
        let starIndex = -1;
        let matchIndex = 0;
        while (searchIndex < search.length) {
          if (templateIndex < template.length && (template[templateIndex] === search[searchIndex] || template[templateIndex] === "*")) {
            if (template[templateIndex] === "*") {
              starIndex = templateIndex;
              matchIndex = searchIndex;
              templateIndex++;
            } else {
              searchIndex++;
              templateIndex++;
            }
          } else if (starIndex !== -1) {
            templateIndex = starIndex + 1;
            matchIndex++;
            searchIndex = matchIndex;
          } else {
            return false;
          }
        }
        while (templateIndex < template.length && template[templateIndex] === "*") {
          templateIndex++;
        }
        return templateIndex === template.length;
      }
      function disable() {
        const namespaces = [
          ...createDebug.names,
          ...createDebug.skips.map((namespace) => "-" + namespace)
        ].join(",");
        createDebug.enable("");
        return namespaces;
      }
      function enabled(name) {
        for (const skip of createDebug.skips) {
          if (matchesTemplate(name, skip)) {
            return false;
          }
        }
        for (const ns of createDebug.names) {
          if (matchesTemplate(name, ns)) {
            return true;
          }
        }
        return false;
      }
      function coerce(val) {
        if (val instanceof Error) {
          return val.stack || val.message;
        }
        return val;
      }
      function destroy() {
        console.warn("Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.");
      }
      createDebug.enable(createDebug.load());
      return createDebug;
    }
    module.exports = setup;
  }
});

// ../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/browser.js
var require_browser = __commonJS({
  "../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/browser.js"(exports, module) {
    exports.formatArgs = formatArgs;
    exports.save = save;
    exports.load = load;
    exports.useColors = useColors;
    exports.storage = localstorage();
    exports.destroy = /* @__PURE__ */ (() => {
      let warned = false;
      return () => {
        if (!warned) {
          warned = true;
          console.warn("Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.");
        }
      };
    })();
    exports.colors = [
      "#0000CC",
      "#0000FF",
      "#0033CC",
      "#0033FF",
      "#0066CC",
      "#0066FF",
      "#0099CC",
      "#0099FF",
      "#00CC00",
      "#00CC33",
      "#00CC66",
      "#00CC99",
      "#00CCCC",
      "#00CCFF",
      "#3300CC",
      "#3300FF",
      "#3333CC",
      "#3333FF",
      "#3366CC",
      "#3366FF",
      "#3399CC",
      "#3399FF",
      "#33CC00",
      "#33CC33",
      "#33CC66",
      "#33CC99",
      "#33CCCC",
      "#33CCFF",
      "#6600CC",
      "#6600FF",
      "#6633CC",
      "#6633FF",
      "#66CC00",
      "#66CC33",
      "#9900CC",
      "#9900FF",
      "#9933CC",
      "#9933FF",
      "#99CC00",
      "#99CC33",
      "#CC0000",
      "#CC0033",
      "#CC0066",
      "#CC0099",
      "#CC00CC",
      "#CC00FF",
      "#CC3300",
      "#CC3333",
      "#CC3366",
      "#CC3399",
      "#CC33CC",
      "#CC33FF",
      "#CC6600",
      "#CC6633",
      "#CC9900",
      "#CC9933",
      "#CCCC00",
      "#CCCC33",
      "#FF0000",
      "#FF0033",
      "#FF0066",
      "#FF0099",
      "#FF00CC",
      "#FF00FF",
      "#FF3300",
      "#FF3333",
      "#FF3366",
      "#FF3399",
      "#FF33CC",
      "#FF33FF",
      "#FF6600",
      "#FF6633",
      "#FF9900",
      "#FF9933",
      "#FFCC00",
      "#FFCC33"
    ];
    function useColors() {
      if (typeof window !== "undefined" && window.process && (window.process.type === "renderer" || window.process.__nwjs)) {
        return true;
      }
      if (typeof navigator !== "undefined" && navigator.userAgent && navigator.userAgent.toLowerCase().match(/(edge|trident)\/(\d+)/)) {
        return false;
      }
      let m;
      return typeof document !== "undefined" && document.documentElement && document.documentElement.style && document.documentElement.style.WebkitAppearance || // Is firebug? http://stackoverflow.com/a/398120/376773
      typeof window !== "undefined" && window.console && (window.console.firebug || window.console.exception && window.console.table) || // Is firefox >= v31?
      // https://developer.mozilla.org/en-US/docs/Tools/Web_Console#Styling_messages
      typeof navigator !== "undefined" && navigator.userAgent && (m = navigator.userAgent.toLowerCase().match(/firefox\/(\d+)/)) && parseInt(m[1], 10) >= 31 || // Double check webkit in userAgent just in case we are in a worker
      typeof navigator !== "undefined" && navigator.userAgent && navigator.userAgent.toLowerCase().match(/applewebkit\/(\d+)/);
    }
    function formatArgs(args) {
      args[0] = (this.useColors ? "%c" : "") + this.namespace + (this.useColors ? " %c" : " ") + args[0] + (this.useColors ? "%c " : " ") + "+" + module.exports.humanize(this.diff);
      if (!this.useColors) {
        return;
      }
      const c = "color: " + this.color;
      args.splice(1, 0, c, "color: inherit");
      let index2 = 0;
      let lastC = 0;
      args[0].replace(/%[a-zA-Z%]/g, (match) => {
        if (match === "%%") {
          return;
        }
        index2++;
        if (match === "%c") {
          lastC = index2;
        }
      });
      args.splice(lastC, 0, c);
    }
    exports.log = console.debug || console.log || (() => {
    });
    function save(namespaces) {
      try {
        if (namespaces) {
          exports.storage.setItem("debug", namespaces);
        } else {
          exports.storage.removeItem("debug");
        }
      } catch (error) {
      }
    }
    function load() {
      let r;
      try {
        r = exports.storage.getItem("debug") || exports.storage.getItem("DEBUG");
      } catch (error) {
      }
      if (!r && typeof process !== "undefined" && "env" in process) {
        r = process.env.DEBUG;
      }
      return r;
    }
    function localstorage() {
      try {
        return localStorage;
      } catch (error) {
      }
    }
    module.exports = require_common()(exports);
    var { formatters } = module.exports;
    formatters.j = function(v) {
      try {
        return JSON.stringify(v);
      } catch (error) {
        return "[UnexpectedJSONParseError]: " + error.message;
      }
    };
  }
});

// ../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/node.js
var require_node = __commonJS({
  "../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/node.js"(exports, module) {
    var tty = __require("tty");
    var util4 = __require("util");
    exports.init = init;
    exports.log = log;
    exports.formatArgs = formatArgs;
    exports.save = save;
    exports.load = load;
    exports.useColors = useColors;
    exports.destroy = util4.deprecate(
      () => {
      },
      "Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`."
    );
    exports.colors = [6, 2, 3, 4, 5, 1];
    try {
      const supportsColor = __require("supports-color");
      if (supportsColor && (supportsColor.stderr || supportsColor).level >= 2) {
        exports.colors = [
          20,
          21,
          26,
          27,
          32,
          33,
          38,
          39,
          40,
          41,
          42,
          43,
          44,
          45,
          56,
          57,
          62,
          63,
          68,
          69,
          74,
          75,
          76,
          77,
          78,
          79,
          80,
          81,
          92,
          93,
          98,
          99,
          112,
          113,
          128,
          129,
          134,
          135,
          148,
          149,
          160,
          161,
          162,
          163,
          164,
          165,
          166,
          167,
          168,
          169,
          170,
          171,
          172,
          173,
          178,
          179,
          184,
          185,
          196,
          197,
          198,
          199,
          200,
          201,
          202,
          203,
          204,
          205,
          206,
          207,
          208,
          209,
          214,
          215,
          220,
          221
        ];
      }
    } catch (error) {
    }
    exports.inspectOpts = Object.keys(process.env).filter((key) => {
      return /^debug_/i.test(key);
    }).reduce((obj, key) => {
      const prop = key.substring(6).toLowerCase().replace(/_([a-z])/g, (_, k) => {
        return k.toUpperCase();
      });
      let val = process.env[key];
      if (/^(yes|on|true|enabled)$/i.test(val)) {
        val = true;
      } else if (/^(no|off|false|disabled)$/i.test(val)) {
        val = false;
      } else if (val === "null") {
        val = null;
      } else {
        val = Number(val);
      }
      obj[prop] = val;
      return obj;
    }, {});
    function useColors() {
      return "colors" in exports.inspectOpts ? Boolean(exports.inspectOpts.colors) : tty.isatty(process.stderr.fd);
    }
    function formatArgs(args) {
      const { namespace: name, useColors: useColors2 } = this;
      if (useColors2) {
        const c = this.color;
        const colorCode = "\x1B[3" + (c < 8 ? c : "8;5;" + c);
        const prefix = `  ${colorCode};1m${name} \x1B[0m`;
        args[0] = prefix + args[0].split("\n").join("\n" + prefix);
        args.push(colorCode + "m+" + module.exports.humanize(this.diff) + "\x1B[0m");
      } else {
        args[0] = getDate() + name + " " + args[0];
      }
    }
    function getDate() {
      if (exports.inspectOpts.hideDate) {
        return "";
      }
      return (/* @__PURE__ */ new Date()).toISOString() + " ";
    }
    function log(...args) {
      return process.stderr.write(util4.formatWithOptions(exports.inspectOpts, ...args) + "\n");
    }
    function save(namespaces) {
      if (namespaces) {
        process.env.DEBUG = namespaces;
      } else {
        delete process.env.DEBUG;
      }
    }
    function load() {
      return process.env.DEBUG;
    }
    function init(debug) {
      debug.inspectOpts = {};
      const keys = Object.keys(exports.inspectOpts);
      for (let i = 0; i < keys.length; i++) {
        debug.inspectOpts[keys[i]] = exports.inspectOpts[keys[i]];
      }
    }
    module.exports = require_common()(exports);
    var { formatters } = module.exports;
    formatters.o = function(v) {
      this.inspectOpts.colors = this.useColors;
      return util4.inspect(v, this.inspectOpts).split("\n").map((str) => str.trim()).join(" ");
    };
    formatters.O = function(v) {
      this.inspectOpts.colors = this.useColors;
      return util4.inspect(v, this.inspectOpts);
    };
  }
});

// ../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/index.js
var require_src = __commonJS({
  "../../../node_modules/.pnpm/debug@4.4.3/node_modules/debug/src/index.js"(exports, module) {
    if (typeof process === "undefined" || process.type === "renderer" || process.browser === true || process.__nwjs) {
      module.exports = require_browser();
    } else {
      module.exports = require_node();
    }
  }
});

// ../../../node_modules/.pnpm/agent-base@6.0.2/node_modules/agent-base/dist/src/promisify.js
var require_promisify = __commonJS({
  "../../../node_modules/.pnpm/agent-base@6.0.2/node_modules/agent-base/dist/src/promisify.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    function promisify(fn) {
      return function(req, opts) {
        return new Promise((resolve, reject) => {
          fn.call(this, req, opts, (err, rtn) => {
            if (err) {
              reject(err);
            } else {
              resolve(rtn);
            }
          });
        });
      };
    }
    exports.default = promisify;
  }
});

// ../../../node_modules/.pnpm/agent-base@6.0.2/node_modules/agent-base/dist/src/index.js
var require_src2 = __commonJS({
  "../../../node_modules/.pnpm/agent-base@6.0.2/node_modules/agent-base/dist/src/index.js"(exports, module) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    var events_1 = __require("events");
    var debug_1 = __importDefault(require_src());
    var promisify_1 = __importDefault(require_promisify());
    var debug = debug_1.default("agent-base");
    function isAgent(v) {
      return Boolean(v) && typeof v.addRequest === "function";
    }
    function isSecureEndpoint() {
      const { stack } = new Error();
      if (typeof stack !== "string")
        return false;
      return stack.split("\n").some((l) => l.indexOf("(https.js:") !== -1 || l.indexOf("node:https:") !== -1);
    }
    function createAgent(callback, opts) {
      return new createAgent.Agent(callback, opts);
    }
    (function(createAgent2) {
      class Agent extends events_1.EventEmitter {
        constructor(callback, _opts) {
          super();
          let opts = _opts;
          if (typeof callback === "function") {
            this.callback = callback;
          } else if (callback) {
            opts = callback;
          }
          this.timeout = null;
          if (opts && typeof opts.timeout === "number") {
            this.timeout = opts.timeout;
          }
          this.maxFreeSockets = 1;
          this.maxSockets = 1;
          this.maxTotalSockets = Infinity;
          this.sockets = {};
          this.freeSockets = {};
          this.requests = {};
          this.options = {};
        }
        get defaultPort() {
          if (typeof this.explicitDefaultPort === "number") {
            return this.explicitDefaultPort;
          }
          return isSecureEndpoint() ? 443 : 80;
        }
        set defaultPort(v) {
          this.explicitDefaultPort = v;
        }
        get protocol() {
          if (typeof this.explicitProtocol === "string") {
            return this.explicitProtocol;
          }
          return isSecureEndpoint() ? "https:" : "http:";
        }
        set protocol(v) {
          this.explicitProtocol = v;
        }
        callback(req, opts, fn) {
          throw new Error('"agent-base" has no default implementation, you must subclass and override `callback()`');
        }
        /**
         * Called by node-core's "_http_client.js" module when creating
         * a new HTTP request with this Agent instance.
         *
         * @api public
         */
        addRequest(req, _opts) {
          const opts = Object.assign({}, _opts);
          if (typeof opts.secureEndpoint !== "boolean") {
            opts.secureEndpoint = isSecureEndpoint();
          }
          if (opts.host == null) {
            opts.host = "localhost";
          }
          if (opts.port == null) {
            opts.port = opts.secureEndpoint ? 443 : 80;
          }
          if (opts.protocol == null) {
            opts.protocol = opts.secureEndpoint ? "https:" : "http:";
          }
          if (opts.host && opts.path) {
            delete opts.path;
          }
          delete opts.agent;
          delete opts.hostname;
          delete opts._defaultAgent;
          delete opts.defaultPort;
          delete opts.createConnection;
          req._last = true;
          req.shouldKeepAlive = false;
          let timedOut = false;
          let timeoutId = null;
          const timeoutMs = opts.timeout || this.timeout;
          const onerror = (err) => {
            if (req._hadError)
              return;
            req.emit("error", err);
            req._hadError = true;
          };
          const ontimeout = () => {
            timeoutId = null;
            timedOut = true;
            const err = new Error(`A "socket" was not created for HTTP request before ${timeoutMs}ms`);
            err.code = "ETIMEOUT";
            onerror(err);
          };
          const callbackError = (err) => {
            if (timedOut)
              return;
            if (timeoutId !== null) {
              clearTimeout(timeoutId);
              timeoutId = null;
            }
            onerror(err);
          };
          const onsocket = (socket) => {
            if (timedOut)
              return;
            if (timeoutId != null) {
              clearTimeout(timeoutId);
              timeoutId = null;
            }
            if (isAgent(socket)) {
              debug("Callback returned another Agent instance %o", socket.constructor.name);
              socket.addRequest(req, opts);
              return;
            }
            if (socket) {
              socket.once("free", () => {
                this.freeSocket(socket, opts);
              });
              req.onSocket(socket);
              return;
            }
            const err = new Error(`no Duplex stream was returned to agent-base for \`${req.method} ${req.path}\``);
            onerror(err);
          };
          if (typeof this.callback !== "function") {
            onerror(new Error("`callback` is not defined"));
            return;
          }
          if (!this.promisifiedCallback) {
            if (this.callback.length >= 3) {
              debug("Converting legacy callback function to promise");
              this.promisifiedCallback = promisify_1.default(this.callback);
            } else {
              this.promisifiedCallback = this.callback;
            }
          }
          if (typeof timeoutMs === "number" && timeoutMs > 0) {
            timeoutId = setTimeout(ontimeout, timeoutMs);
          }
          if ("port" in opts && typeof opts.port !== "number") {
            opts.port = Number(opts.port);
          }
          try {
            debug("Resolving socket for %o request: %o", opts.protocol, `${req.method} ${req.path}`);
            Promise.resolve(this.promisifiedCallback(req, opts)).then(onsocket, callbackError);
          } catch (err) {
            Promise.reject(err).catch(callbackError);
          }
        }
        freeSocket(socket, opts) {
          debug("Freeing socket %o %o", socket.constructor.name, opts);
          socket.destroy();
        }
        destroy() {
          debug("Destroying agent %o", this.constructor.name);
        }
      }
      createAgent2.Agent = Agent;
      createAgent2.prototype = createAgent2.Agent.prototype;
    })(createAgent || (createAgent = {}));
    module.exports = createAgent;
  }
});

// ../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/parse-proxy-response.js
var require_parse_proxy_response = __commonJS({
  "../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/parse-proxy-response.js"(exports) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var debug_1 = __importDefault(require_src());
    var debug = debug_1.default("https-proxy-agent:parse-proxy-response");
    function parseProxyResponse(socket) {
      return new Promise((resolve, reject) => {
        let buffersLength = 0;
        const buffers = [];
        function read() {
          const b = socket.read();
          if (b)
            ondata(b);
          else
            socket.once("readable", read);
        }
        function cleanup() {
          socket.removeListener("end", onend);
          socket.removeListener("error", onerror);
          socket.removeListener("close", onclose);
          socket.removeListener("readable", read);
        }
        function onclose(err) {
          debug("onclose had error %o", err);
        }
        function onend() {
          debug("onend");
        }
        function onerror(err) {
          cleanup();
          debug("onerror %o", err);
          reject(err);
        }
        function ondata(b) {
          buffers.push(b);
          buffersLength += b.length;
          const buffered = Buffer.concat(buffers, buffersLength);
          const endOfHeaders = buffered.indexOf("\r\n\r\n");
          if (endOfHeaders === -1) {
            debug("have not received end of HTTP headers yet...");
            read();
            return;
          }
          const firstLine = buffered.toString("ascii", 0, buffered.indexOf("\r\n"));
          const statusCode = +firstLine.split(" ")[1];
          debug("got proxy server response: %o", firstLine);
          resolve({
            statusCode,
            buffered
          });
        }
        socket.on("error", onerror);
        socket.on("close", onclose);
        socket.on("end", onend);
        read();
      });
    }
    exports.default = parseProxyResponse;
  }
});

// ../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/agent.js
var require_agent = __commonJS({
  "../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/agent.js"(exports) {
    "use strict";
    var __awaiter = exports && exports.__awaiter || function(thisArg, _arguments, P, generator) {
      function adopt(value) {
        return value instanceof P ? value : new P(function(resolve) {
          resolve(value);
        });
      }
      return new (P || (P = Promise))(function(resolve, reject) {
        function fulfilled(value) {
          try {
            step(generator.next(value));
          } catch (e) {
            reject(e);
          }
        }
        function rejected(value) {
          try {
            step(generator["throw"](value));
          } catch (e) {
            reject(e);
          }
        }
        function step(result) {
          result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected);
        }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
      });
    };
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    Object.defineProperty(exports, "__esModule", { value: true });
    var net_1 = __importDefault(__require("net"));
    var tls_1 = __importDefault(__require("tls"));
    var url_1 = __importDefault(__require("url"));
    var assert_1 = __importDefault(__require("assert"));
    var debug_1 = __importDefault(require_src());
    var agent_base_1 = require_src2();
    var parse_proxy_response_1 = __importDefault(require_parse_proxy_response());
    var debug = debug_1.default("https-proxy-agent:agent");
    var HttpsProxyAgent2 = class extends agent_base_1.Agent {
      constructor(_opts) {
        let opts;
        if (typeof _opts === "string") {
          opts = url_1.default.parse(_opts);
        } else {
          opts = _opts;
        }
        if (!opts) {
          throw new Error("an HTTP(S) proxy server `host` and `port` must be specified!");
        }
        debug("creating new HttpsProxyAgent instance: %o", opts);
        super(opts);
        const proxy = Object.assign({}, opts);
        this.secureProxy = opts.secureProxy || isHTTPS(proxy.protocol);
        proxy.host = proxy.hostname || proxy.host;
        if (typeof proxy.port === "string") {
          proxy.port = parseInt(proxy.port, 10);
        }
        if (!proxy.port && proxy.host) {
          proxy.port = this.secureProxy ? 443 : 80;
        }
        if (this.secureProxy && !("ALPNProtocols" in proxy)) {
          proxy.ALPNProtocols = ["http 1.1"];
        }
        if (proxy.host && proxy.path) {
          delete proxy.path;
          delete proxy.pathname;
        }
        this.proxy = proxy;
      }
      /**
       * Called when the node-core HTTP client library is creating a
       * new HTTP request.
       *
       * @api protected
       */
      callback(req, opts) {
        return __awaiter(this, void 0, void 0, function* () {
          const { proxy, secureProxy } = this;
          let socket;
          if (secureProxy) {
            debug("Creating `tls.Socket`: %o", proxy);
            socket = tls_1.default.connect(proxy);
          } else {
            debug("Creating `net.Socket`: %o", proxy);
            socket = net_1.default.connect(proxy);
          }
          const headers = Object.assign({}, proxy.headers);
          const hostname = `${opts.host}:${opts.port}`;
          let payload = `CONNECT ${hostname} HTTP/1.1\r
`;
          if (proxy.auth) {
            headers["Proxy-Authorization"] = `Basic ${Buffer.from(proxy.auth).toString("base64")}`;
          }
          let { host, port, secureEndpoint } = opts;
          if (!isDefaultPort(port, secureEndpoint)) {
            host += `:${port}`;
          }
          headers.Host = host;
          headers.Connection = "close";
          for (const name of Object.keys(headers)) {
            payload += `${name}: ${headers[name]}\r
`;
          }
          const proxyResponsePromise = parse_proxy_response_1.default(socket);
          socket.write(`${payload}\r
`);
          const { statusCode, buffered } = yield proxyResponsePromise;
          if (statusCode === 200) {
            req.once("socket", resume);
            if (opts.secureEndpoint) {
              debug("Upgrading socket connection to TLS");
              const servername = opts.servername || opts.host;
              return tls_1.default.connect(Object.assign(Object.assign({}, omit(opts, "host", "hostname", "path", "port")), {
                socket,
                servername
              }));
            }
            return socket;
          }
          socket.destroy();
          const fakeSocket = new net_1.default.Socket({ writable: false });
          fakeSocket.readable = true;
          req.once("socket", (s) => {
            debug("replaying proxy buffer for failed request");
            assert_1.default(s.listenerCount("data") > 0);
            s.push(buffered);
            s.push(null);
          });
          return fakeSocket;
        });
      }
    };
    exports.default = HttpsProxyAgent2;
    function resume(socket) {
      socket.resume();
    }
    function isDefaultPort(port, secure) {
      return Boolean(!secure && port === 80 || secure && port === 443);
    }
    function isHTTPS(protocol) {
      return typeof protocol === "string" ? /^https:?$/i.test(protocol) : false;
    }
    function omit(obj, ...keys) {
      const ret = {};
      let key;
      for (key in obj) {
        if (!keys.includes(key)) {
          ret[key] = obj[key];
        }
      }
      return ret;
    }
  }
});

// ../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/index.js
var require_dist = __commonJS({
  "../../../node_modules/.pnpm/https-proxy-agent@5.0.1/node_modules/https-proxy-agent/dist/index.js"(exports, module) {
    "use strict";
    var __importDefault = exports && exports.__importDefault || function(mod) {
      return mod && mod.__esModule ? mod : { "default": mod };
    };
    var agent_1 = __importDefault(require_agent());
    function createHttpsProxyAgent(opts) {
      return new agent_1.default(opts);
    }
    (function(createHttpsProxyAgent2) {
      createHttpsProxyAgent2.HttpsProxyAgent = agent_1.default;
      createHttpsProxyAgent2.prototype = agent_1.default.prototype;
    })(createHttpsProxyAgent || (createHttpsProxyAgent = {}));
    module.exports = createHttpsProxyAgent;
  }
});

// ../../../node_modules/.pnpm/follow-redirects@1.16.0/node_modules/follow-redirects/debug.js
var require_debug = __commonJS({
  "../../../node_modules/.pnpm/follow-redirects@1.16.0/node_modules/follow-redirects/debug.js"(exports, module) {
    var debug;
    module.exports = function() {
      if (!debug) {
        try {
          debug = require_src()("follow-redirects");
        } catch (error) {
        }
        if (typeof debug !== "function") {
          debug = function() {
          };
        }
      }
      debug.apply(null, arguments);
    };
  }
});

// ../../../node_modules/.pnpm/follow-redirects@1.16.0/node_modules/follow-redirects/index.js
var require_follow_redirects = __commonJS({
  "../../../node_modules/.pnpm/follow-redirects@1.16.0/node_modules/follow-redirects/index.js"(exports, module) {
    var url2 = __require("url");
    var URL2 = url2.URL;
    var http3 = __require("http");
    var https2 = __require("https");
    var Writable = __require("stream").Writable;
    var assert2 = __require("assert");
    var debug = require_debug();
    (function detectUnsupportedEnvironment() {
      var looksLikeNode = typeof process !== "undefined";
      var looksLikeBrowser = typeof window !== "undefined" && typeof document !== "undefined";
      var looksLikeV8 = isFunction3(Error.captureStackTrace);
      if (!looksLikeNode && (looksLikeBrowser || !looksLikeV8)) {
        console.warn("The follow-redirects package should be excluded from browser builds.");
      }
    })();
    var useNativeURL = false;
    try {
      assert2(new URL2(""));
    } catch (error) {
      useNativeURL = error.code === "ERR_INVALID_URL";
    }
    var sensitiveHeaders = [
      "Authorization",
      "Proxy-Authorization",
      "Cookie"
    ];
    var preservedUrlFields = [
      "auth",
      "host",
      "hostname",
      "href",
      "path",
      "pathname",
      "port",
      "protocol",
      "query",
      "search",
      "hash"
    ];
    var events2 = ["abort", "aborted", "connect", "error", "socket", "timeout"];
    var eventHandlers = /* @__PURE__ */ Object.create(null);
    events2.forEach(function(event) {
      eventHandlers[event] = function(arg1, arg2, arg3) {
        this._redirectable.emit(event, arg1, arg2, arg3);
      };
    });
    var InvalidUrlError = createErrorType(
      "ERR_INVALID_URL",
      "Invalid URL",
      TypeError
    );
    var RedirectionError = createErrorType(
      "ERR_FR_REDIRECTION_FAILURE",
      "Redirected request failed"
    );
    var TooManyRedirectsError = createErrorType(
      "ERR_FR_TOO_MANY_REDIRECTS",
      "Maximum number of redirects exceeded",
      RedirectionError
    );
    var MaxBodyLengthExceededError = createErrorType(
      "ERR_FR_MAX_BODY_LENGTH_EXCEEDED",
      "Request body larger than maxBodyLength limit"
    );
    var WriteAfterEndError = createErrorType(
      "ERR_STREAM_WRITE_AFTER_END",
      "write after end"
    );
    var destroy = Writable.prototype.destroy || noop2;
    function RedirectableRequest(options, responseCallback) {
      Writable.call(this);
      this._sanitizeOptions(options);
      this._options = options;
      this._ended = false;
      this._ending = false;
      this._redirectCount = 0;
      this._redirects = [];
      this._requestBodyLength = 0;
      this._requestBodyBuffers = [];
      if (responseCallback) {
        this.on("response", responseCallback);
      }
      var self2 = this;
      this._onNativeResponse = function(response) {
        try {
          self2._processResponse(response);
        } catch (cause) {
          self2.emit("error", cause instanceof RedirectionError ? cause : new RedirectionError({ cause }));
        }
      };
      this._headerFilter = new RegExp("^(?:" + sensitiveHeaders.concat(options.sensitiveHeaders).map(escapeRegex).join("|") + ")$", "i");
      this._performRequest();
    }
    RedirectableRequest.prototype = Object.create(Writable.prototype);
    RedirectableRequest.prototype.abort = function() {
      destroyRequest(this._currentRequest);
      this._currentRequest.abort();
      this.emit("abort");
    };
    RedirectableRequest.prototype.destroy = function(error) {
      destroyRequest(this._currentRequest, error);
      destroy.call(this, error);
      return this;
    };
    RedirectableRequest.prototype.write = function(data, encoding, callback) {
      if (this._ending) {
        throw new WriteAfterEndError();
      }
      if (!isString2(data) && !isBuffer2(data)) {
        throw new TypeError("data should be a string, Buffer or Uint8Array");
      }
      if (isFunction3(encoding)) {
        callback = encoding;
        encoding = null;
      }
      if (data.length === 0) {
        if (callback) {
          callback();
        }
        return;
      }
      if (this._requestBodyLength + data.length <= this._options.maxBodyLength) {
        this._requestBodyLength += data.length;
        this._requestBodyBuffers.push({ data, encoding });
        this._currentRequest.write(data, encoding, callback);
      } else {
        this.emit("error", new MaxBodyLengthExceededError());
        this.abort();
      }
    };
    RedirectableRequest.prototype.end = function(data, encoding, callback) {
      if (isFunction3(data)) {
        callback = data;
        data = encoding = null;
      } else if (isFunction3(encoding)) {
        callback = encoding;
        encoding = null;
      }
      if (!data) {
        this._ended = this._ending = true;
        this._currentRequest.end(null, null, callback);
      } else {
        var self2 = this;
        var currentRequest = this._currentRequest;
        this.write(data, encoding, function() {
          self2._ended = true;
          currentRequest.end(null, null, callback);
        });
        this._ending = true;
      }
    };
    RedirectableRequest.prototype.setHeader = function(name, value) {
      this._options.headers[name] = value;
      this._currentRequest.setHeader(name, value);
    };
    RedirectableRequest.prototype.removeHeader = function(name) {
      delete this._options.headers[name];
      this._currentRequest.removeHeader(name);
    };
    RedirectableRequest.prototype.setTimeout = function(msecs, callback) {
      var self2 = this;
      function destroyOnTimeout(socket) {
        socket.setTimeout(msecs);
        socket.removeListener("timeout", socket.destroy);
        socket.addListener("timeout", socket.destroy);
      }
      function startTimer(socket) {
        if (self2._timeout) {
          clearTimeout(self2._timeout);
        }
        self2._timeout = setTimeout(function() {
          self2.emit("timeout");
          clearTimer();
        }, msecs);
        destroyOnTimeout(socket);
      }
      function clearTimer() {
        if (self2._timeout) {
          clearTimeout(self2._timeout);
          self2._timeout = null;
        }
        self2.removeListener("abort", clearTimer);
        self2.removeListener("error", clearTimer);
        self2.removeListener("response", clearTimer);
        self2.removeListener("close", clearTimer);
        if (callback) {
          self2.removeListener("timeout", callback);
        }
        if (!self2.socket) {
          self2._currentRequest.removeListener("socket", startTimer);
        }
      }
      if (callback) {
        this.on("timeout", callback);
      }
      if (this.socket) {
        startTimer(this.socket);
      } else {
        this._currentRequest.once("socket", startTimer);
      }
      this.on("socket", destroyOnTimeout);
      this.on("abort", clearTimer);
      this.on("error", clearTimer);
      this.on("response", clearTimer);
      this.on("close", clearTimer);
      return this;
    };
    [
      "flushHeaders",
      "getHeader",
      "setNoDelay",
      "setSocketKeepAlive"
    ].forEach(function(method) {
      RedirectableRequest.prototype[method] = function(a, b) {
        return this._currentRequest[method](a, b);
      };
    });
    ["aborted", "connection", "socket"].forEach(function(property) {
      Object.defineProperty(RedirectableRequest.prototype, property, {
        get: function() {
          return this._currentRequest[property];
        }
      });
    });
    RedirectableRequest.prototype._sanitizeOptions = function(options) {
      if (!options.headers) {
        options.headers = {};
      }
      if (!isArray2(options.sensitiveHeaders)) {
        options.sensitiveHeaders = [];
      }
      if (options.host) {
        if (!options.hostname) {
          options.hostname = options.host;
        }
        delete options.host;
      }
      if (!options.pathname && options.path) {
        var searchPos = options.path.indexOf("?");
        if (searchPos < 0) {
          options.pathname = options.path;
        } else {
          options.pathname = options.path.substring(0, searchPos);
          options.search = options.path.substring(searchPos);
        }
      }
    };
    RedirectableRequest.prototype._performRequest = function() {
      var protocol = this._options.protocol;
      var nativeProtocol = this._options.nativeProtocols[protocol];
      if (!nativeProtocol) {
        throw new TypeError("Unsupported protocol " + protocol);
      }
      if (this._options.agents) {
        var scheme = protocol.slice(0, -1);
        this._options.agent = this._options.agents[scheme];
      }
      var request = this._currentRequest = nativeProtocol.request(this._options, this._onNativeResponse);
      request._redirectable = this;
      for (var event of events2) {
        request.on(event, eventHandlers[event]);
      }
      this._currentUrl = /^\//.test(this._options.path) ? url2.format(this._options) : (
        // When making a request to a proxy, […]
        // a client MUST send the target URI in absolute-form […].
        this._options.path
      );
      if (this._isRedirect) {
        var i = 0;
        var self2 = this;
        var buffers = this._requestBodyBuffers;
        (function writeNext(error) {
          if (request === self2._currentRequest) {
            if (error) {
              self2.emit("error", error);
            } else if (i < buffers.length) {
              var buffer = buffers[i++];
              if (!request.finished) {
                request.write(buffer.data, buffer.encoding, writeNext);
              }
            } else if (self2._ended) {
              request.end();
            }
          }
        })();
      }
    };
    RedirectableRequest.prototype._processResponse = function(response) {
      var statusCode = response.statusCode;
      if (this._options.trackRedirects) {
        this._redirects.push({
          url: this._currentUrl,
          headers: response.headers,
          statusCode
        });
      }
      var location = response.headers.location;
      if (!location || this._options.followRedirects === false || statusCode < 300 || statusCode >= 400) {
        response.responseUrl = this._currentUrl;
        response.redirects = this._redirects;
        this.emit("response", response);
        this._requestBodyBuffers = [];
        return;
      }
      destroyRequest(this._currentRequest);
      response.destroy();
      if (++this._redirectCount > this._options.maxRedirects) {
        throw new TooManyRedirectsError();
      }
      var requestHeaders;
      var beforeRedirect = this._options.beforeRedirect;
      if (beforeRedirect) {
        requestHeaders = Object.assign({
          // The Host header was set by nativeProtocol.request
          Host: response.req.getHeader("host")
        }, this._options.headers);
      }
      var method = this._options.method;
      if ((statusCode === 301 || statusCode === 302) && this._options.method === "POST" || // RFC7231§6.4.4: The 303 (See Other) status code indicates that
      // the server is redirecting the user agent to a different resource […]
      // A user agent can perform a retrieval request targeting that URI
      // (a GET or HEAD request if using HTTP) […]
      statusCode === 303 && !/^(?:GET|HEAD)$/.test(this._options.method)) {
        this._options.method = "GET";
        this._requestBodyBuffers = [];
        removeMatchingHeaders(/^content-/i, this._options.headers);
      }
      var currentHostHeader = removeMatchingHeaders(/^host$/i, this._options.headers);
      var currentUrlParts = parseUrl2(this._currentUrl);
      var currentHost = currentHostHeader || currentUrlParts.host;
      var currentUrl = /^\w+:/.test(location) ? this._currentUrl : url2.format(Object.assign(currentUrlParts, { host: currentHost }));
      var redirectUrl = resolveUrl(location, currentUrl);
      debug("redirecting to", redirectUrl.href);
      this._isRedirect = true;
      spreadUrlObject(redirectUrl, this._options);
      if (redirectUrl.protocol !== currentUrlParts.protocol && redirectUrl.protocol !== "https:" || redirectUrl.host !== currentHost && !isSubdomain(redirectUrl.host, currentHost)) {
        removeMatchingHeaders(this._headerFilter, this._options.headers);
      }
      if (isFunction3(beforeRedirect)) {
        var responseDetails = {
          headers: response.headers,
          statusCode
        };
        var requestDetails = {
          url: currentUrl,
          method,
          headers: requestHeaders
        };
        beforeRedirect(this._options, responseDetails, requestDetails);
        this._sanitizeOptions(this._options);
      }
      this._performRequest();
    };
    function wrap(protocols) {
      var exports2 = {
        maxRedirects: 21,
        maxBodyLength: 10 * 1024 * 1024
      };
      var nativeProtocols = {};
      Object.keys(protocols).forEach(function(scheme) {
        var protocol = scheme + ":";
        var nativeProtocol = nativeProtocols[protocol] = protocols[scheme];
        var wrappedProtocol = exports2[scheme] = Object.create(nativeProtocol);
        function request(input, options, callback) {
          if (isURL(input)) {
            input = spreadUrlObject(input);
          } else if (isString2(input)) {
            input = spreadUrlObject(parseUrl2(input));
          } else {
            callback = options;
            options = validateUrl(input);
            input = { protocol };
          }
          if (isFunction3(options)) {
            callback = options;
            options = null;
          }
          options = Object.assign({
            maxRedirects: exports2.maxRedirects,
            maxBodyLength: exports2.maxBodyLength
          }, input, options);
          options.nativeProtocols = nativeProtocols;
          if (!isString2(options.host) && !isString2(options.hostname)) {
            options.hostname = "::1";
          }
          assert2.equal(options.protocol, protocol, "protocol mismatch");
          debug("options", options);
          return new RedirectableRequest(options, callback);
        }
        function get(input, options, callback) {
          var wrappedRequest = wrappedProtocol.request(input, options, callback);
          wrappedRequest.end();
          return wrappedRequest;
        }
        Object.defineProperties(wrappedProtocol, {
          request: { value: request, configurable: true, enumerable: true, writable: true },
          get: { value: get, configurable: true, enumerable: true, writable: true }
        });
      });
      return exports2;
    }
    function noop2() {
    }
    function parseUrl2(input) {
      var parsed;
      if (useNativeURL) {
        parsed = new URL2(input);
      } else {
        parsed = validateUrl(url2.parse(input));
        if (!isString2(parsed.protocol)) {
          throw new InvalidUrlError({ input });
        }
      }
      return parsed;
    }
    function resolveUrl(relative, base) {
      return useNativeURL ? new URL2(relative, base) : parseUrl2(url2.resolve(base, relative));
    }
    function validateUrl(input) {
      if (/^\[/.test(input.hostname) && !/^\[[:0-9a-f]+\]$/i.test(input.hostname)) {
        throw new InvalidUrlError({ input: input.href || input });
      }
      if (/^\[/.test(input.host) && !/^\[[:0-9a-f]+\](:\d+)?$/i.test(input.host)) {
        throw new InvalidUrlError({ input: input.href || input });
      }
      return input;
    }
    function spreadUrlObject(urlObject, target) {
      var spread3 = target || {};
      for (var key of preservedUrlFields) {
        spread3[key] = urlObject[key];
      }
      if (spread3.hostname.startsWith("[")) {
        spread3.hostname = spread3.hostname.slice(1, -1);
      }
      if (spread3.port !== "") {
        spread3.port = Number(spread3.port);
      }
      spread3.path = spread3.search ? spread3.pathname + spread3.search : spread3.pathname;
      return spread3;
    }
    function removeMatchingHeaders(regex, headers) {
      var lastValue;
      for (var header in headers) {
        if (regex.test(header)) {
          lastValue = headers[header];
          delete headers[header];
        }
      }
      return lastValue === null || typeof lastValue === "undefined" ? void 0 : String(lastValue).trim();
    }
    function createErrorType(code, message, baseClass) {
      function CustomError(properties) {
        if (isFunction3(Error.captureStackTrace)) {
          Error.captureStackTrace(this, this.constructor);
        }
        Object.assign(this, properties || {});
        this.code = code;
        this.message = this.cause ? message + ": " + this.cause.message : message;
      }
      CustomError.prototype = new (baseClass || Error)();
      Object.defineProperties(CustomError.prototype, {
        constructor: {
          value: CustomError,
          enumerable: false
        },
        name: {
          value: "Error [" + code + "]",
          enumerable: false
        }
      });
      return CustomError;
    }
    function destroyRequest(request, error) {
      for (var event of events2) {
        request.removeListener(event, eventHandlers[event]);
      }
      request.on("error", noop2);
      request.destroy(error);
    }
    function isSubdomain(subdomain, domain) {
      assert2(isString2(subdomain) && isString2(domain));
      var dot = subdomain.length - domain.length - 1;
      return dot > 0 && subdomain[dot] === "." && subdomain.endsWith(domain);
    }
    function isArray2(value) {
      return value instanceof Array;
    }
    function isString2(value) {
      return typeof value === "string" || value instanceof String;
    }
    function isFunction3(value) {
      return typeof value === "function";
    }
    function isBuffer2(value) {
      return typeof value === "object" && "length" in value;
    }
    function isURL(value) {
      return URL2 && value instanceof URL2;
    }
    function escapeRegex(regex) {
      return regex.replace(/[\]\\/()*+?.$]/g, "\\$&");
    }
    module.exports = wrap({ http: http3, https: https2 });
    module.exports.wrap = wrap;
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.production.js
var require_react_production = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.production.js"(exports) {
    "use strict";
    var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
    var REACT_PORTAL_TYPE = Symbol.for("react.portal");
    var REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
    var REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode");
    var REACT_PROFILER_TYPE = Symbol.for("react.profiler");
    var REACT_CONSUMER_TYPE = Symbol.for("react.consumer");
    var REACT_CONTEXT_TYPE = Symbol.for("react.context");
    var REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
    var REACT_SUSPENSE_TYPE = Symbol.for("react.suspense");
    var REACT_MEMO_TYPE = Symbol.for("react.memo");
    var REACT_LAZY_TYPE = Symbol.for("react.lazy");
    var REACT_ACTIVITY_TYPE = Symbol.for("react.activity");
    var MAYBE_ITERATOR_SYMBOL = Symbol.iterator;
    function getIteratorFn(maybeIterable) {
      if (null === maybeIterable || "object" !== typeof maybeIterable) return null;
      maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
      return "function" === typeof maybeIterable ? maybeIterable : null;
    }
    var ReactNoopUpdateQueue = {
      isMounted: function() {
        return false;
      },
      enqueueForceUpdate: function() {
      },
      enqueueReplaceState: function() {
      },
      enqueueSetState: function() {
      }
    };
    var assign = Object.assign;
    var emptyObject = {};
    function Component2(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    Component2.prototype.isReactComponent = {};
    Component2.prototype.setState = function(partialState, callback) {
      if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
        throw Error(
          "takes an object of state variables to update or a function which returns an object of state variables."
        );
      this.updater.enqueueSetState(this, partialState, callback, "setState");
    };
    Component2.prototype.forceUpdate = function(callback) {
      this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
    };
    function ComponentDummy() {
    }
    ComponentDummy.prototype = Component2.prototype;
    function PureComponent(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    var pureComponentPrototype = PureComponent.prototype = new ComponentDummy();
    pureComponentPrototype.constructor = PureComponent;
    assign(pureComponentPrototype, Component2.prototype);
    pureComponentPrototype.isPureReactComponent = true;
    var isArrayImpl = Array.isArray;
    function noop2() {
    }
    var ReactSharedInternals = { H: null, A: null, T: null, S: null };
    var hasOwnProperty2 = Object.prototype.hasOwnProperty;
    function ReactElement(type, key, props) {
      var refProp = props.ref;
      return {
        $$typeof: REACT_ELEMENT_TYPE,
        type,
        key,
        ref: void 0 !== refProp ? refProp : null,
        props
      };
    }
    function cloneAndReplaceKey(oldElement, newKey) {
      return ReactElement(oldElement.type, newKey, oldElement.props);
    }
    function isValidElement(object) {
      return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
    }
    function escape(key) {
      var escaperLookup = { "=": "=0", ":": "=2" };
      return "$" + key.replace(/[=:]/g, function(match) {
        return escaperLookup[match];
      });
    }
    var userProvidedKeyEscapeRegex = /\/+/g;
    function getElementKey(element, index2) {
      return "object" === typeof element && null !== element && null != element.key ? escape("" + element.key) : index2.toString(36);
    }
    function resolveThenable(thenable) {
      switch (thenable.status) {
        case "fulfilled":
          return thenable.value;
        case "rejected":
          throw thenable.reason;
        default:
          switch ("string" === typeof thenable.status ? thenable.then(noop2, noop2) : (thenable.status = "pending", thenable.then(
            function(fulfilledValue) {
              "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
            },
            function(error) {
              "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
            }
          )), thenable.status) {
            case "fulfilled":
              return thenable.value;
            case "rejected":
              throw thenable.reason;
          }
      }
      throw thenable;
    }
    function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
      var type = typeof children;
      if ("undefined" === type || "boolean" === type) children = null;
      var invokeCallback = false;
      if (null === children) invokeCallback = true;
      else
        switch (type) {
          case "bigint":
          case "string":
          case "number":
            invokeCallback = true;
            break;
          case "object":
            switch (children.$$typeof) {
              case REACT_ELEMENT_TYPE:
              case REACT_PORTAL_TYPE:
                invokeCallback = true;
                break;
              case REACT_LAZY_TYPE:
                return invokeCallback = children._init, mapIntoArray(
                  invokeCallback(children._payload),
                  array,
                  escapedPrefix,
                  nameSoFar,
                  callback
                );
            }
        }
      if (invokeCallback)
        return callback = callback(children), invokeCallback = "" === nameSoFar ? "." + getElementKey(children, 0) : nameSoFar, isArrayImpl(callback) ? (escapedPrefix = "", null != invokeCallback && (escapedPrefix = invokeCallback.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
          return c;
        })) : null != callback && (isValidElement(callback) && (callback = cloneAndReplaceKey(
          callback,
          escapedPrefix + (null == callback.key || children && children.key === callback.key ? "" : ("" + callback.key).replace(
            userProvidedKeyEscapeRegex,
            "$&/"
          ) + "/") + invokeCallback
        )), array.push(callback)), 1;
      invokeCallback = 0;
      var nextNamePrefix = "" === nameSoFar ? "." : nameSoFar + ":";
      if (isArrayImpl(children))
        for (var i = 0; i < children.length; i++)
          nameSoFar = children[i], type = nextNamePrefix + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if (i = getIteratorFn(children), "function" === typeof i)
        for (children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
          nameSoFar = nameSoFar.value, type = nextNamePrefix + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if ("object" === type) {
        if ("function" === typeof children.then)
          return mapIntoArray(
            resolveThenable(children),
            array,
            escapedPrefix,
            nameSoFar,
            callback
          );
        array = String(children);
        throw Error(
          "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
        );
      }
      return invokeCallback;
    }
    function mapChildren(children, func, context) {
      if (null == children) return children;
      var result = [], count = 0;
      mapIntoArray(children, result, "", "", function(child) {
        return func.call(context, child, count++);
      });
      return result;
    }
    function lazyInitializer(payload) {
      if (-1 === payload._status) {
        var ctor = payload._result;
        ctor = ctor();
        ctor.then(
          function(moduleObject) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 1, payload._result = moduleObject;
          },
          function(error) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 2, payload._result = error;
          }
        );
        -1 === payload._status && (payload._status = 0, payload._result = ctor);
      }
      if (1 === payload._status) return payload._result.default;
      throw payload._result;
    }
    var reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
      if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
        var event = new window.ErrorEvent("error", {
          bubbles: true,
          cancelable: true,
          message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
          error
        });
        if (!window.dispatchEvent(event)) return;
      } else if ("object" === typeof process && "function" === typeof process.emit) {
        process.emit("uncaughtException", error);
        return;
      }
      console.error(error);
    };
    var Children = {
      map: mapChildren,
      forEach: function(children, forEachFunc, forEachContext) {
        mapChildren(
          children,
          function() {
            forEachFunc.apply(this, arguments);
          },
          forEachContext
        );
      },
      count: function(children) {
        var n = 0;
        mapChildren(children, function() {
          n++;
        });
        return n;
      },
      toArray: function(children) {
        return mapChildren(children, function(child) {
          return child;
        }) || [];
      },
      only: function(children) {
        if (!isValidElement(children))
          throw Error(
            "React.Children.only expected to receive a single React element child."
          );
        return children;
      }
    };
    exports.Activity = REACT_ACTIVITY_TYPE;
    exports.Children = Children;
    exports.Component = Component2;
    exports.Fragment = REACT_FRAGMENT_TYPE;
    exports.Profiler = REACT_PROFILER_TYPE;
    exports.PureComponent = PureComponent;
    exports.StrictMode = REACT_STRICT_MODE_TYPE;
    exports.Suspense = REACT_SUSPENSE_TYPE;
    exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
    exports.__COMPILER_RUNTIME = {
      __proto__: null,
      c: function(size) {
        return ReactSharedInternals.H.useMemoCache(size);
      }
    };
    exports.cache = function(fn) {
      return function() {
        return fn.apply(null, arguments);
      };
    };
    exports.cacheSignal = function() {
      return null;
    };
    exports.cloneElement = function(element, config, children) {
      if (null === element || void 0 === element)
        throw Error(
          "The argument must be a React element, but you passed " + element + "."
        );
      var props = assign({}, element.props), key = element.key;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          !hasOwnProperty2.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
      var propName = arguments.length - 2;
      if (1 === propName) props.children = children;
      else if (1 < propName) {
        for (var childArray = Array(propName), i = 0; i < propName; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      return ReactElement(element.type, key, props);
    };
    exports.createContext = function(defaultValue) {
      defaultValue = {
        $$typeof: REACT_CONTEXT_TYPE,
        _currentValue: defaultValue,
        _currentValue2: defaultValue,
        _threadCount: 0,
        Provider: null,
        Consumer: null
      };
      defaultValue.Provider = defaultValue;
      defaultValue.Consumer = {
        $$typeof: REACT_CONSUMER_TYPE,
        _context: defaultValue
      };
      return defaultValue;
    };
    exports.createElement = function(type, config, children) {
      var propName, props = {}, key = null;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          hasOwnProperty2.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (props[propName] = config[propName]);
      var childrenLength = arguments.length - 2;
      if (1 === childrenLength) props.children = children;
      else if (1 < childrenLength) {
        for (var childArray = Array(childrenLength), i = 0; i < childrenLength; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      if (type && type.defaultProps)
        for (propName in childrenLength = type.defaultProps, childrenLength)
          void 0 === props[propName] && (props[propName] = childrenLength[propName]);
      return ReactElement(type, key, props);
    };
    exports.createRef = function() {
      return { current: null };
    };
    exports.forwardRef = function(render) {
      return { $$typeof: REACT_FORWARD_REF_TYPE, render };
    };
    exports.isValidElement = isValidElement;
    exports.lazy = function(ctor) {
      return {
        $$typeof: REACT_LAZY_TYPE,
        _payload: { _status: -1, _result: ctor },
        _init: lazyInitializer
      };
    };
    exports.memo = function(type, compare) {
      return {
        $$typeof: REACT_MEMO_TYPE,
        type,
        compare: void 0 === compare ? null : compare
      };
    };
    exports.startTransition = function(scope) {
      var prevTransition = ReactSharedInternals.T, currentTransition = {};
      ReactSharedInternals.T = currentTransition;
      try {
        var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
        null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
        "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && returnValue.then(noop2, reportGlobalError);
      } catch (error) {
        reportGlobalError(error);
      } finally {
        null !== prevTransition && null !== currentTransition.types && (prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
      }
    };
    exports.unstable_useCacheRefresh = function() {
      return ReactSharedInternals.H.useCacheRefresh();
    };
    exports.use = function(usable) {
      return ReactSharedInternals.H.use(usable);
    };
    exports.useActionState = function(action, initialState, permalink) {
      return ReactSharedInternals.H.useActionState(action, initialState, permalink);
    };
    exports.useCallback = function(callback, deps) {
      return ReactSharedInternals.H.useCallback(callback, deps);
    };
    exports.useContext = function(Context) {
      return ReactSharedInternals.H.useContext(Context);
    };
    exports.useDebugValue = function() {
    };
    exports.useDeferredValue = function(value, initialValue) {
      return ReactSharedInternals.H.useDeferredValue(value, initialValue);
    };
    exports.useEffect = function(create3, deps) {
      return ReactSharedInternals.H.useEffect(create3, deps);
    };
    exports.useEffectEvent = function(callback) {
      return ReactSharedInternals.H.useEffectEvent(callback);
    };
    exports.useId = function() {
      return ReactSharedInternals.H.useId();
    };
    exports.useImperativeHandle = function(ref, create3, deps) {
      return ReactSharedInternals.H.useImperativeHandle(ref, create3, deps);
    };
    exports.useInsertionEffect = function(create3, deps) {
      return ReactSharedInternals.H.useInsertionEffect(create3, deps);
    };
    exports.useLayoutEffect = function(create3, deps) {
      return ReactSharedInternals.H.useLayoutEffect(create3, deps);
    };
    exports.useMemo = function(create3, deps) {
      return ReactSharedInternals.H.useMemo(create3, deps);
    };
    exports.useOptimistic = function(passthrough, reducer) {
      return ReactSharedInternals.H.useOptimistic(passthrough, reducer);
    };
    exports.useReducer = function(reducer, initialArg, init) {
      return ReactSharedInternals.H.useReducer(reducer, initialArg, init);
    };
    exports.useRef = function(initialValue) {
      return ReactSharedInternals.H.useRef(initialValue);
    };
    exports.useState = function(initialState) {
      return ReactSharedInternals.H.useState(initialState);
    };
    exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
      return ReactSharedInternals.H.useSyncExternalStore(
        subscribe,
        getSnapshot,
        getServerSnapshot
      );
    };
    exports.useTransition = function() {
      return ReactSharedInternals.H.useTransition();
    };
    exports.version = "19.2.8";
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.development.js
var require_react_development = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.development.js"(exports, module) {
    "use strict";
    "production" !== process.env.NODE_ENV && function() {
      function defineDeprecationWarning(methodName, info) {
        Object.defineProperty(Component2.prototype, methodName, {
          get: function() {
            console.warn(
              "%s(...) is deprecated in plain JavaScript React classes. %s",
              info[0],
              info[1]
            );
          }
        });
      }
      function getIteratorFn(maybeIterable) {
        if (null === maybeIterable || "object" !== typeof maybeIterable)
          return null;
        maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
        return "function" === typeof maybeIterable ? maybeIterable : null;
      }
      function warnNoop(publicInstance, callerName) {
        publicInstance = (publicInstance = publicInstance.constructor) && (publicInstance.displayName || publicInstance.name) || "ReactClass";
        var warningKey = publicInstance + "." + callerName;
        didWarnStateUpdateForUnmountedComponent[warningKey] || (console.error(
          "Can't call %s on a component that is not yet mounted. This is a no-op, but it might indicate a bug in your application. Instead, assign to `this.state` directly or define a `state = {};` class property with the desired state in the %s component.",
          callerName,
          publicInstance
        ), didWarnStateUpdateForUnmountedComponent[warningKey] = true);
      }
      function Component2(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function ComponentDummy() {
      }
      function PureComponent(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function noop2() {
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function checkKeyStringCoercion(value) {
        try {
          testStringCoercion(value);
          var JSCompiler_inline_result = false;
        } catch (e) {
          JSCompiler_inline_result = true;
        }
        if (JSCompiler_inline_result) {
          JSCompiler_inline_result = console;
          var JSCompiler_temp_const = JSCompiler_inline_result.error;
          var JSCompiler_inline_result$jscomp$0 = "function" === typeof Symbol && Symbol.toStringTag && value[Symbol.toStringTag] || value.constructor.name || "Object";
          JSCompiler_temp_const.call(
            JSCompiler_inline_result,
            "The provided key is an unsupported type %s. This value must be coerced to a string before using it here.",
            JSCompiler_inline_result$jscomp$0
          );
          return testStringCoercion(value);
        }
      }
      function getComponentNameFromType(type) {
        if (null == type) return null;
        if ("function" === typeof type)
          return type.$$typeof === REACT_CLIENT_REFERENCE ? null : type.displayName || type.name || null;
        if ("string" === typeof type) return type;
        switch (type) {
          case REACT_FRAGMENT_TYPE:
            return "Fragment";
          case REACT_PROFILER_TYPE:
            return "Profiler";
          case REACT_STRICT_MODE_TYPE:
            return "StrictMode";
          case REACT_SUSPENSE_TYPE:
            return "Suspense";
          case REACT_SUSPENSE_LIST_TYPE:
            return "SuspenseList";
          case REACT_ACTIVITY_TYPE:
            return "Activity";
        }
        if ("object" === typeof type)
          switch ("number" === typeof type.tag && console.error(
            "Received an unexpected object in getComponentNameFromType(). This is likely a bug in React. Please file an issue."
          ), type.$$typeof) {
            case REACT_PORTAL_TYPE:
              return "Portal";
            case REACT_CONTEXT_TYPE:
              return type.displayName || "Context";
            case REACT_CONSUMER_TYPE:
              return (type._context.displayName || "Context") + ".Consumer";
            case REACT_FORWARD_REF_TYPE:
              var innerType = type.render;
              type = type.displayName;
              type || (type = innerType.displayName || innerType.name || "", type = "" !== type ? "ForwardRef(" + type + ")" : "ForwardRef");
              return type;
            case REACT_MEMO_TYPE:
              return innerType = type.displayName || null, null !== innerType ? innerType : getComponentNameFromType(type.type) || "Memo";
            case REACT_LAZY_TYPE:
              innerType = type._payload;
              type = type._init;
              try {
                return getComponentNameFromType(type(innerType));
              } catch (x) {
              }
          }
        return null;
      }
      function getTaskName(type) {
        if (type === REACT_FRAGMENT_TYPE) return "<>";
        if ("object" === typeof type && null !== type && type.$$typeof === REACT_LAZY_TYPE)
          return "<...>";
        try {
          var name = getComponentNameFromType(type);
          return name ? "<" + name + ">" : "<...>";
        } catch (x) {
          return "<...>";
        }
      }
      function getOwner() {
        var dispatcher = ReactSharedInternals.A;
        return null === dispatcher ? null : dispatcher.getOwner();
      }
      function UnknownOwner() {
        return Error("react-stack-top-frame");
      }
      function hasValidKey(config) {
        if (hasOwnProperty2.call(config, "key")) {
          var getter = Object.getOwnPropertyDescriptor(config, "key").get;
          if (getter && getter.isReactWarning) return false;
        }
        return void 0 !== config.key;
      }
      function defineKeyPropWarningGetter(props, displayName) {
        function warnAboutAccessingKey() {
          specialPropKeyWarningShown || (specialPropKeyWarningShown = true, console.error(
            "%s: `key` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://react.dev/link/special-props)",
            displayName
          ));
        }
        warnAboutAccessingKey.isReactWarning = true;
        Object.defineProperty(props, "key", {
          get: warnAboutAccessingKey,
          configurable: true
        });
      }
      function elementRefGetterWithDeprecationWarning() {
        var componentName = getComponentNameFromType(this.type);
        didWarnAboutElementRef[componentName] || (didWarnAboutElementRef[componentName] = true, console.error(
          "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release."
        ));
        componentName = this.props.ref;
        return void 0 !== componentName ? componentName : null;
      }
      function ReactElement(type, key, props, owner, debugStack, debugTask) {
        var refProp = props.ref;
        type = {
          $$typeof: REACT_ELEMENT_TYPE,
          type,
          key,
          props,
          _owner: owner
        };
        null !== (void 0 !== refProp ? refProp : null) ? Object.defineProperty(type, "ref", {
          enumerable: false,
          get: elementRefGetterWithDeprecationWarning
        }) : Object.defineProperty(type, "ref", { enumerable: false, value: null });
        type._store = {};
        Object.defineProperty(type._store, "validated", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: 0
        });
        Object.defineProperty(type, "_debugInfo", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: null
        });
        Object.defineProperty(type, "_debugStack", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugStack
        });
        Object.defineProperty(type, "_debugTask", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugTask
        });
        Object.freeze && (Object.freeze(type.props), Object.freeze(type));
        return type;
      }
      function cloneAndReplaceKey(oldElement, newKey) {
        newKey = ReactElement(
          oldElement.type,
          newKey,
          oldElement.props,
          oldElement._owner,
          oldElement._debugStack,
          oldElement._debugTask
        );
        oldElement._store && (newKey._store.validated = oldElement._store.validated);
        return newKey;
      }
      function validateChildKeys(node) {
        isValidElement(node) ? node._store && (node._store.validated = 1) : "object" === typeof node && null !== node && node.$$typeof === REACT_LAZY_TYPE && ("fulfilled" === node._payload.status ? isValidElement(node._payload.value) && node._payload.value._store && (node._payload.value._store.validated = 1) : node._store && (node._store.validated = 1));
      }
      function isValidElement(object) {
        return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
      }
      function escape(key) {
        var escaperLookup = { "=": "=0", ":": "=2" };
        return "$" + key.replace(/[=:]/g, function(match) {
          return escaperLookup[match];
        });
      }
      function getElementKey(element, index2) {
        return "object" === typeof element && null !== element && null != element.key ? (checkKeyStringCoercion(element.key), escape("" + element.key)) : index2.toString(36);
      }
      function resolveThenable(thenable) {
        switch (thenable.status) {
          case "fulfilled":
            return thenable.value;
          case "rejected":
            throw thenable.reason;
          default:
            switch ("string" === typeof thenable.status ? thenable.then(noop2, noop2) : (thenable.status = "pending", thenable.then(
              function(fulfilledValue) {
                "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
              },
              function(error) {
                "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            )), thenable.status) {
              case "fulfilled":
                return thenable.value;
              case "rejected":
                throw thenable.reason;
            }
        }
        throw thenable;
      }
      function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
        var type = typeof children;
        if ("undefined" === type || "boolean" === type) children = null;
        var invokeCallback = false;
        if (null === children) invokeCallback = true;
        else
          switch (type) {
            case "bigint":
            case "string":
            case "number":
              invokeCallback = true;
              break;
            case "object":
              switch (children.$$typeof) {
                case REACT_ELEMENT_TYPE:
                case REACT_PORTAL_TYPE:
                  invokeCallback = true;
                  break;
                case REACT_LAZY_TYPE:
                  return invokeCallback = children._init, mapIntoArray(
                    invokeCallback(children._payload),
                    array,
                    escapedPrefix,
                    nameSoFar,
                    callback
                  );
              }
          }
        if (invokeCallback) {
          invokeCallback = children;
          callback = callback(invokeCallback);
          var childKey = "" === nameSoFar ? "." + getElementKey(invokeCallback, 0) : nameSoFar;
          isArrayImpl(callback) ? (escapedPrefix = "", null != childKey && (escapedPrefix = childKey.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
            return c;
          })) : null != callback && (isValidElement(callback) && (null != callback.key && (invokeCallback && invokeCallback.key === callback.key || checkKeyStringCoercion(callback.key)), escapedPrefix = cloneAndReplaceKey(
            callback,
            escapedPrefix + (null == callback.key || invokeCallback && invokeCallback.key === callback.key ? "" : ("" + callback.key).replace(
              userProvidedKeyEscapeRegex,
              "$&/"
            ) + "/") + childKey
          ), "" !== nameSoFar && null != invokeCallback && isValidElement(invokeCallback) && null == invokeCallback.key && invokeCallback._store && !invokeCallback._store.validated && (escapedPrefix._store.validated = 2), callback = escapedPrefix), array.push(callback));
          return 1;
        }
        invokeCallback = 0;
        childKey = "" === nameSoFar ? "." : nameSoFar + ":";
        if (isArrayImpl(children))
          for (var i = 0; i < children.length; i++)
            nameSoFar = children[i], type = childKey + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if (i = getIteratorFn(children), "function" === typeof i)
          for (i === children.entries && (didWarnAboutMaps || console.warn(
            "Using Maps as children is not supported. Use an array of keyed ReactElements instead."
          ), didWarnAboutMaps = true), children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
            nameSoFar = nameSoFar.value, type = childKey + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if ("object" === type) {
          if ("function" === typeof children.then)
            return mapIntoArray(
              resolveThenable(children),
              array,
              escapedPrefix,
              nameSoFar,
              callback
            );
          array = String(children);
          throw Error(
            "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
          );
        }
        return invokeCallback;
      }
      function mapChildren(children, func, context) {
        if (null == children) return children;
        var result = [], count = 0;
        mapIntoArray(children, result, "", "", function(child) {
          return func.call(context, child, count++);
        });
        return result;
      }
      function lazyInitializer(payload) {
        if (-1 === payload._status) {
          var ioInfo = payload._ioInfo;
          null != ioInfo && (ioInfo.start = ioInfo.end = performance.now());
          ioInfo = payload._result;
          var thenable = ioInfo();
          thenable.then(
            function(moduleObject) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 1;
                payload._result = moduleObject;
                var _ioInfo = payload._ioInfo;
                null != _ioInfo && (_ioInfo.end = performance.now());
                void 0 === thenable.status && (thenable.status = "fulfilled", thenable.value = moduleObject);
              }
            },
            function(error) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 2;
                payload._result = error;
                var _ioInfo2 = payload._ioInfo;
                null != _ioInfo2 && (_ioInfo2.end = performance.now());
                void 0 === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            }
          );
          ioInfo = payload._ioInfo;
          if (null != ioInfo) {
            ioInfo.value = thenable;
            var displayName = thenable.displayName;
            "string" === typeof displayName && (ioInfo.name = displayName);
          }
          -1 === payload._status && (payload._status = 0, payload._result = thenable);
        }
        if (1 === payload._status)
          return ioInfo = payload._result, void 0 === ioInfo && console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))\n\nDid you accidentally put curly braces around the import?",
            ioInfo
          ), "default" in ioInfo || console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))",
            ioInfo
          ), ioInfo.default;
        throw payload._result;
      }
      function resolveDispatcher() {
        var dispatcher = ReactSharedInternals.H;
        null === dispatcher && console.error(
          "Invalid hook call. Hooks can only be called inside of the body of a function component. This could happen for one of the following reasons:\n1. You might have mismatching versions of React and the renderer (such as React DOM)\n2. You might be breaking the Rules of Hooks\n3. You might have more than one copy of React in the same app\nSee https://react.dev/link/invalid-hook-call for tips about how to debug and fix this problem."
        );
        return dispatcher;
      }
      function releaseAsyncTransition() {
        ReactSharedInternals.asyncTransitions--;
      }
      function enqueueTask(task) {
        if (null === enqueueTaskImpl)
          try {
            var requireString = ("require" + Math.random()).slice(0, 7);
            enqueueTaskImpl = (module && module[requireString]).call(
              module,
              "timers"
            ).setImmediate;
          } catch (_err) {
            enqueueTaskImpl = function(callback) {
              false === didWarnAboutMessageChannel && (didWarnAboutMessageChannel = true, "undefined" === typeof MessageChannel && console.error(
                "This browser does not have a MessageChannel implementation, so enqueuing tasks via await act(async () => ...) will fail. Please file an issue at https://github.com/facebook/react/issues if you encounter this warning."
              ));
              var channel = new MessageChannel();
              channel.port1.onmessage = callback;
              channel.port2.postMessage(void 0);
            };
          }
        return enqueueTaskImpl(task);
      }
      function aggregateErrors(errors) {
        return 1 < errors.length && "function" === typeof AggregateError ? new AggregateError(errors) : errors[0];
      }
      function popActScope(prevActQueue, prevActScopeDepth) {
        prevActScopeDepth !== actScopeDepth - 1 && console.error(
          "You seem to have overlapping act() calls, this is not supported. Be sure to await previous act() calls before making a new one. "
        );
        actScopeDepth = prevActScopeDepth;
      }
      function recursivelyFlushAsyncActWork(returnValue, resolve, reject) {
        var queue = ReactSharedInternals.actQueue;
        if (null !== queue)
          if (0 !== queue.length)
            try {
              flushActQueue(queue);
              enqueueTask(function() {
                return recursivelyFlushAsyncActWork(returnValue, resolve, reject);
              });
              return;
            } catch (error) {
              ReactSharedInternals.thrownErrors.push(error);
            }
          else ReactSharedInternals.actQueue = null;
        0 < ReactSharedInternals.thrownErrors.length ? (queue = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, reject(queue)) : resolve(returnValue);
      }
      function flushActQueue(queue) {
        if (!isFlushing) {
          isFlushing = true;
          var i = 0;
          try {
            for (; i < queue.length; i++) {
              var callback = queue[i];
              do {
                ReactSharedInternals.didUsePromise = false;
                var continuation = callback(false);
                if (null !== continuation) {
                  if (ReactSharedInternals.didUsePromise) {
                    queue[i] = callback;
                    queue.splice(0, i);
                    return;
                  }
                  callback = continuation;
                } else break;
              } while (1);
            }
            queue.length = 0;
          } catch (error) {
            queue.splice(0, i + 1), ReactSharedInternals.thrownErrors.push(error);
          } finally {
            isFlushing = false;
          }
        }
      }
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart(Error());
      var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element"), REACT_PORTAL_TYPE = Symbol.for("react.portal"), REACT_FRAGMENT_TYPE = Symbol.for("react.fragment"), REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode"), REACT_PROFILER_TYPE = Symbol.for("react.profiler"), REACT_CONSUMER_TYPE = Symbol.for("react.consumer"), REACT_CONTEXT_TYPE = Symbol.for("react.context"), REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref"), REACT_SUSPENSE_TYPE = Symbol.for("react.suspense"), REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list"), REACT_MEMO_TYPE = Symbol.for("react.memo"), REACT_LAZY_TYPE = Symbol.for("react.lazy"), REACT_ACTIVITY_TYPE = Symbol.for("react.activity"), MAYBE_ITERATOR_SYMBOL = Symbol.iterator, didWarnStateUpdateForUnmountedComponent = {}, ReactNoopUpdateQueue = {
        isMounted: function() {
          return false;
        },
        enqueueForceUpdate: function(publicInstance) {
          warnNoop(publicInstance, "forceUpdate");
        },
        enqueueReplaceState: function(publicInstance) {
          warnNoop(publicInstance, "replaceState");
        },
        enqueueSetState: function(publicInstance) {
          warnNoop(publicInstance, "setState");
        }
      }, assign = Object.assign, emptyObject = {};
      Object.freeze(emptyObject);
      Component2.prototype.isReactComponent = {};
      Component2.prototype.setState = function(partialState, callback) {
        if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
          throw Error(
            "takes an object of state variables to update or a function which returns an object of state variables."
          );
        this.updater.enqueueSetState(this, partialState, callback, "setState");
      };
      Component2.prototype.forceUpdate = function(callback) {
        this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
      };
      var deprecatedAPIs = {
        isMounted: [
          "isMounted",
          "Instead, make sure to clean up subscriptions and pending requests in componentWillUnmount to prevent memory leaks."
        ],
        replaceState: [
          "replaceState",
          "Refactor your code to use setState instead (see https://github.com/facebook/react/issues/3236)."
        ]
      };
      for (fnName in deprecatedAPIs)
        deprecatedAPIs.hasOwnProperty(fnName) && defineDeprecationWarning(fnName, deprecatedAPIs[fnName]);
      ComponentDummy.prototype = Component2.prototype;
      deprecatedAPIs = PureComponent.prototype = new ComponentDummy();
      deprecatedAPIs.constructor = PureComponent;
      assign(deprecatedAPIs, Component2.prototype);
      deprecatedAPIs.isPureReactComponent = true;
      var isArrayImpl = Array.isArray, REACT_CLIENT_REFERENCE = Symbol.for("react.client.reference"), ReactSharedInternals = {
        H: null,
        A: null,
        T: null,
        S: null,
        actQueue: null,
        asyncTransitions: 0,
        isBatchingLegacy: false,
        didScheduleLegacyUpdate: false,
        didUsePromise: false,
        thrownErrors: [],
        getCurrentStack: null,
        recentlyCreatedOwnerStacks: 0
      }, hasOwnProperty2 = Object.prototype.hasOwnProperty, createTask = console.createTask ? console.createTask : function() {
        return null;
      };
      deprecatedAPIs = {
        react_stack_bottom_frame: function(callStackForError) {
          return callStackForError();
        }
      };
      var specialPropKeyWarningShown, didWarnAboutOldJSXRuntime;
      var didWarnAboutElementRef = {};
      var unknownOwnerDebugStack = deprecatedAPIs.react_stack_bottom_frame.bind(
        deprecatedAPIs,
        UnknownOwner
      )();
      var unknownOwnerDebugTask = createTask(getTaskName(UnknownOwner));
      var didWarnAboutMaps = false, userProvidedKeyEscapeRegex = /\/+/g, reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
        if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
          var event = new window.ErrorEvent("error", {
            bubbles: true,
            cancelable: true,
            message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
            error
          });
          if (!window.dispatchEvent(event)) return;
        } else if ("object" === typeof process && "function" === typeof process.emit) {
          process.emit("uncaughtException", error);
          return;
        }
        console.error(error);
      }, didWarnAboutMessageChannel = false, enqueueTaskImpl = null, actScopeDepth = 0, didWarnNoAwaitAct = false, isFlushing = false, queueSeveralMicrotasks = "function" === typeof queueMicrotask ? function(callback) {
        queueMicrotask(function() {
          return queueMicrotask(callback);
        });
      } : enqueueTask;
      deprecatedAPIs = Object.freeze({
        __proto__: null,
        c: function(size) {
          return resolveDispatcher().useMemoCache(size);
        }
      });
      var fnName = {
        map: mapChildren,
        forEach: function(children, forEachFunc, forEachContext) {
          mapChildren(
            children,
            function() {
              forEachFunc.apply(this, arguments);
            },
            forEachContext
          );
        },
        count: function(children) {
          var n = 0;
          mapChildren(children, function() {
            n++;
          });
          return n;
        },
        toArray: function(children) {
          return mapChildren(children, function(child) {
            return child;
          }) || [];
        },
        only: function(children) {
          if (!isValidElement(children))
            throw Error(
              "React.Children.only expected to receive a single React element child."
            );
          return children;
        }
      };
      exports.Activity = REACT_ACTIVITY_TYPE;
      exports.Children = fnName;
      exports.Component = Component2;
      exports.Fragment = REACT_FRAGMENT_TYPE;
      exports.Profiler = REACT_PROFILER_TYPE;
      exports.PureComponent = PureComponent;
      exports.StrictMode = REACT_STRICT_MODE_TYPE;
      exports.Suspense = REACT_SUSPENSE_TYPE;
      exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
      exports.__COMPILER_RUNTIME = deprecatedAPIs;
      exports.act = function(callback) {
        var prevActQueue = ReactSharedInternals.actQueue, prevActScopeDepth = actScopeDepth;
        actScopeDepth++;
        var queue = ReactSharedInternals.actQueue = null !== prevActQueue ? prevActQueue : [], didAwaitActCall = false;
        try {
          var result = callback();
        } catch (error) {
          ReactSharedInternals.thrownErrors.push(error);
        }
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw popActScope(prevActQueue, prevActScopeDepth), callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        if (null !== result && "object" === typeof result && "function" === typeof result.then) {
          var thenable = result;
          queueSeveralMicrotasks(function() {
            didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
              "You called act(async () => ...) without await. This could lead to unexpected testing behaviour, interleaving multiple act calls and mixing their scopes. You should - await act(async () => ...);"
            ));
          });
          return {
            then: function(resolve, reject) {
              didAwaitActCall = true;
              thenable.then(
                function(returnValue) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  if (0 === prevActScopeDepth) {
                    try {
                      flushActQueue(queue), enqueueTask(function() {
                        return recursivelyFlushAsyncActWork(
                          returnValue,
                          resolve,
                          reject
                        );
                      });
                    } catch (error$0) {
                      ReactSharedInternals.thrownErrors.push(error$0);
                    }
                    if (0 < ReactSharedInternals.thrownErrors.length) {
                      var _thrownError = aggregateErrors(
                        ReactSharedInternals.thrownErrors
                      );
                      ReactSharedInternals.thrownErrors.length = 0;
                      reject(_thrownError);
                    }
                  } else resolve(returnValue);
                },
                function(error) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  0 < ReactSharedInternals.thrownErrors.length ? (error = aggregateErrors(
                    ReactSharedInternals.thrownErrors
                  ), ReactSharedInternals.thrownErrors.length = 0, reject(error)) : reject(error);
                }
              );
            }
          };
        }
        var returnValue$jscomp$0 = result;
        popActScope(prevActQueue, prevActScopeDepth);
        0 === prevActScopeDepth && (flushActQueue(queue), 0 !== queue.length && queueSeveralMicrotasks(function() {
          didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
            "A component suspended inside an `act` scope, but the `act` call was not awaited. When testing React components that depend on asynchronous data, you must await the result:\n\nawait act(() => ...)"
          ));
        }), ReactSharedInternals.actQueue = null);
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        return {
          then: function(resolve, reject) {
            didAwaitActCall = true;
            0 === prevActScopeDepth ? (ReactSharedInternals.actQueue = queue, enqueueTask(function() {
              return recursivelyFlushAsyncActWork(
                returnValue$jscomp$0,
                resolve,
                reject
              );
            })) : resolve(returnValue$jscomp$0);
          }
        };
      };
      exports.cache = function(fn) {
        return function() {
          return fn.apply(null, arguments);
        };
      };
      exports.cacheSignal = function() {
        return null;
      };
      exports.captureOwnerStack = function() {
        var getCurrentStack = ReactSharedInternals.getCurrentStack;
        return null === getCurrentStack ? null : getCurrentStack();
      };
      exports.cloneElement = function(element, config, children) {
        if (null === element || void 0 === element)
          throw Error(
            "The argument must be a React element, but you passed " + element + "."
          );
        var props = assign({}, element.props), key = element.key, owner = element._owner;
        if (null != config) {
          var JSCompiler_inline_result;
          a: {
            if (hasOwnProperty2.call(config, "ref") && (JSCompiler_inline_result = Object.getOwnPropertyDescriptor(
              config,
              "ref"
            ).get) && JSCompiler_inline_result.isReactWarning) {
              JSCompiler_inline_result = false;
              break a;
            }
            JSCompiler_inline_result = void 0 !== config.ref;
          }
          JSCompiler_inline_result && (owner = getOwner());
          hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key);
          for (propName in config)
            !hasOwnProperty2.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
        }
        var propName = arguments.length - 2;
        if (1 === propName) props.children = children;
        else if (1 < propName) {
          JSCompiler_inline_result = Array(propName);
          for (var i = 0; i < propName; i++)
            JSCompiler_inline_result[i] = arguments[i + 2];
          props.children = JSCompiler_inline_result;
        }
        props = ReactElement(
          element.type,
          key,
          props,
          owner,
          element._debugStack,
          element._debugTask
        );
        for (key = 2; key < arguments.length; key++)
          validateChildKeys(arguments[key]);
        return props;
      };
      exports.createContext = function(defaultValue) {
        defaultValue = {
          $$typeof: REACT_CONTEXT_TYPE,
          _currentValue: defaultValue,
          _currentValue2: defaultValue,
          _threadCount: 0,
          Provider: null,
          Consumer: null
        };
        defaultValue.Provider = defaultValue;
        defaultValue.Consumer = {
          $$typeof: REACT_CONSUMER_TYPE,
          _context: defaultValue
        };
        defaultValue._currentRenderer = null;
        defaultValue._currentRenderer2 = null;
        return defaultValue;
      };
      exports.createElement = function(type, config, children) {
        for (var i = 2; i < arguments.length; i++)
          validateChildKeys(arguments[i]);
        i = {};
        var key = null;
        if (null != config)
          for (propName in didWarnAboutOldJSXRuntime || !("__self" in config) || "key" in config || (didWarnAboutOldJSXRuntime = true, console.warn(
            "Your app (or one of its dependencies) is using an outdated JSX transform. Update to the modern JSX transform for faster performance: https://react.dev/link/new-jsx-transform"
          )), hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key), config)
            hasOwnProperty2.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (i[propName] = config[propName]);
        var childrenLength = arguments.length - 2;
        if (1 === childrenLength) i.children = children;
        else if (1 < childrenLength) {
          for (var childArray = Array(childrenLength), _i = 0; _i < childrenLength; _i++)
            childArray[_i] = arguments[_i + 2];
          Object.freeze && Object.freeze(childArray);
          i.children = childArray;
        }
        if (type && type.defaultProps)
          for (propName in childrenLength = type.defaultProps, childrenLength)
            void 0 === i[propName] && (i[propName] = childrenLength[propName]);
        key && defineKeyPropWarningGetter(
          i,
          "function" === typeof type ? type.displayName || type.name || "Unknown" : type
        );
        var propName = 1e4 > ReactSharedInternals.recentlyCreatedOwnerStacks++;
        return ReactElement(
          type,
          key,
          i,
          getOwner(),
          propName ? Error("react-stack-top-frame") : unknownOwnerDebugStack,
          propName ? createTask(getTaskName(type)) : unknownOwnerDebugTask
        );
      };
      exports.createRef = function() {
        var refObject = { current: null };
        Object.seal(refObject);
        return refObject;
      };
      exports.forwardRef = function(render) {
        null != render && render.$$typeof === REACT_MEMO_TYPE ? console.error(
          "forwardRef requires a render function but received a `memo` component. Instead of forwardRef(memo(...)), use memo(forwardRef(...))."
        ) : "function" !== typeof render ? console.error(
          "forwardRef requires a render function but was given %s.",
          null === render ? "null" : typeof render
        ) : 0 !== render.length && 2 !== render.length && console.error(
          "forwardRef render functions accept exactly two parameters: props and ref. %s",
          1 === render.length ? "Did you forget to use the ref parameter?" : "Any additional parameter will be undefined."
        );
        null != render && null != render.defaultProps && console.error(
          "forwardRef render functions do not support defaultProps. Did you accidentally pass a React component?"
        );
        var elementType = { $$typeof: REACT_FORWARD_REF_TYPE, render }, ownName;
        Object.defineProperty(elementType, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            render.name || render.displayName || (Object.defineProperty(render, "name", { value: name }), render.displayName = name);
          }
        });
        return elementType;
      };
      exports.isValidElement = isValidElement;
      exports.lazy = function(ctor) {
        ctor = { _status: -1, _result: ctor };
        var lazyType = {
          $$typeof: REACT_LAZY_TYPE,
          _payload: ctor,
          _init: lazyInitializer
        }, ioInfo = {
          name: "lazy",
          start: -1,
          end: -1,
          value: null,
          owner: null,
          debugStack: Error("react-stack-top-frame"),
          debugTask: console.createTask ? console.createTask("lazy()") : null
        };
        ctor._ioInfo = ioInfo;
        lazyType._debugInfo = [{ awaited: ioInfo }];
        return lazyType;
      };
      exports.memo = function(type, compare) {
        null == type && console.error(
          "memo: The first argument must be a component. Instead received: %s",
          null === type ? "null" : typeof type
        );
        compare = {
          $$typeof: REACT_MEMO_TYPE,
          type,
          compare: void 0 === compare ? null : compare
        };
        var ownName;
        Object.defineProperty(compare, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            type.name || type.displayName || (Object.defineProperty(type, "name", { value: name }), type.displayName = name);
          }
        });
        return compare;
      };
      exports.startTransition = function(scope) {
        var prevTransition = ReactSharedInternals.T, currentTransition = {};
        currentTransition._updatedFibers = /* @__PURE__ */ new Set();
        ReactSharedInternals.T = currentTransition;
        try {
          var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
          null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
          "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && (ReactSharedInternals.asyncTransitions++, returnValue.then(releaseAsyncTransition, releaseAsyncTransition), returnValue.then(noop2, reportGlobalError));
        } catch (error) {
          reportGlobalError(error);
        } finally {
          null === prevTransition && currentTransition._updatedFibers && (scope = currentTransition._updatedFibers.size, currentTransition._updatedFibers.clear(), 10 < scope && console.warn(
            "Detected a large number of updates inside startTransition. If this is due to a subscription please re-write it to use React provided hooks. Otherwise concurrent mode guarantees are off the table."
          )), null !== prevTransition && null !== currentTransition.types && (null !== prevTransition.types && prevTransition.types !== currentTransition.types && console.error(
            "We expected inner Transitions to have transferred the outer types set and that you cannot add to the outer Transition while inside the inner.This is a bug in React."
          ), prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
        }
      };
      exports.unstable_useCacheRefresh = function() {
        return resolveDispatcher().useCacheRefresh();
      };
      exports.use = function(usable) {
        return resolveDispatcher().use(usable);
      };
      exports.useActionState = function(action, initialState, permalink) {
        return resolveDispatcher().useActionState(
          action,
          initialState,
          permalink
        );
      };
      exports.useCallback = function(callback, deps) {
        return resolveDispatcher().useCallback(callback, deps);
      };
      exports.useContext = function(Context) {
        var dispatcher = resolveDispatcher();
        Context.$$typeof === REACT_CONSUMER_TYPE && console.error(
          "Calling useContext(Context.Consumer) is not supported and will cause bugs. Did you mean to call useContext(Context) instead?"
        );
        return dispatcher.useContext(Context);
      };
      exports.useDebugValue = function(value, formatterFn) {
        return resolveDispatcher().useDebugValue(value, formatterFn);
      };
      exports.useDeferredValue = function(value, initialValue) {
        return resolveDispatcher().useDeferredValue(value, initialValue);
      };
      exports.useEffect = function(create3, deps) {
        null == create3 && console.warn(
          "React Hook useEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useEffect(create3, deps);
      };
      exports.useEffectEvent = function(callback) {
        return resolveDispatcher().useEffectEvent(callback);
      };
      exports.useId = function() {
        return resolveDispatcher().useId();
      };
      exports.useImperativeHandle = function(ref, create3, deps) {
        return resolveDispatcher().useImperativeHandle(ref, create3, deps);
      };
      exports.useInsertionEffect = function(create3, deps) {
        null == create3 && console.warn(
          "React Hook useInsertionEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useInsertionEffect(create3, deps);
      };
      exports.useLayoutEffect = function(create3, deps) {
        null == create3 && console.warn(
          "React Hook useLayoutEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useLayoutEffect(create3, deps);
      };
      exports.useMemo = function(create3, deps) {
        return resolveDispatcher().useMemo(create3, deps);
      };
      exports.useOptimistic = function(passthrough, reducer) {
        return resolveDispatcher().useOptimistic(passthrough, reducer);
      };
      exports.useReducer = function(reducer, initialArg, init) {
        return resolveDispatcher().useReducer(reducer, initialArg, init);
      };
      exports.useRef = function(initialValue) {
        return resolveDispatcher().useRef(initialValue);
      };
      exports.useState = function(initialState) {
        return resolveDispatcher().useState(initialState);
      };
      exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
        return resolveDispatcher().useSyncExternalStore(
          subscribe,
          getSnapshot,
          getServerSnapshot
        );
      };
      exports.useTransition = function() {
        return resolveDispatcher().useTransition();
      };
      exports.version = "19.2.8";
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop(Error());
    }();
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/index.js
var require_react = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/index.js"(exports, module) {
    "use strict";
    if (process.env.NODE_ENV === "production") {
      module.exports = require_react_production();
    } else {
      module.exports = require_react_development();
    }
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react-jsx-runtime.production.js
var require_react_jsx_runtime_production = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react-jsx-runtime.production.js"(exports) {
    "use strict";
    var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
    var REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
    function jsxProd(type, config, maybeKey) {
      var key = null;
      void 0 !== maybeKey && (key = "" + maybeKey);
      void 0 !== config.key && (key = "" + config.key);
      if ("key" in config) {
        maybeKey = {};
        for (var propName in config)
          "key" !== propName && (maybeKey[propName] = config[propName]);
      } else maybeKey = config;
      config = maybeKey.ref;
      return {
        $$typeof: REACT_ELEMENT_TYPE,
        type,
        key,
        ref: void 0 !== config ? config : null,
        props: maybeKey
      };
    }
    exports.Fragment = REACT_FRAGMENT_TYPE;
    exports.jsx = jsxProd;
    exports.jsxs = jsxProd;
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react-jsx-runtime.development.js
var require_react_jsx_runtime_development = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react-jsx-runtime.development.js"(exports) {
    "use strict";
    "production" !== process.env.NODE_ENV && function() {
      function getComponentNameFromType(type) {
        if (null == type) return null;
        if ("function" === typeof type)
          return type.$$typeof === REACT_CLIENT_REFERENCE ? null : type.displayName || type.name || null;
        if ("string" === typeof type) return type;
        switch (type) {
          case REACT_FRAGMENT_TYPE:
            return "Fragment";
          case REACT_PROFILER_TYPE:
            return "Profiler";
          case REACT_STRICT_MODE_TYPE:
            return "StrictMode";
          case REACT_SUSPENSE_TYPE:
            return "Suspense";
          case REACT_SUSPENSE_LIST_TYPE:
            return "SuspenseList";
          case REACT_ACTIVITY_TYPE:
            return "Activity";
        }
        if ("object" === typeof type)
          switch ("number" === typeof type.tag && console.error(
            "Received an unexpected object in getComponentNameFromType(). This is likely a bug in React. Please file an issue."
          ), type.$$typeof) {
            case REACT_PORTAL_TYPE:
              return "Portal";
            case REACT_CONTEXT_TYPE:
              return type.displayName || "Context";
            case REACT_CONSUMER_TYPE:
              return (type._context.displayName || "Context") + ".Consumer";
            case REACT_FORWARD_REF_TYPE:
              var innerType = type.render;
              type = type.displayName;
              type || (type = innerType.displayName || innerType.name || "", type = "" !== type ? "ForwardRef(" + type + ")" : "ForwardRef");
              return type;
            case REACT_MEMO_TYPE:
              return innerType = type.displayName || null, null !== innerType ? innerType : getComponentNameFromType(type.type) || "Memo";
            case REACT_LAZY_TYPE:
              innerType = type._payload;
              type = type._init;
              try {
                return getComponentNameFromType(type(innerType));
              } catch (x) {
              }
          }
        return null;
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function checkKeyStringCoercion(value) {
        try {
          testStringCoercion(value);
          var JSCompiler_inline_result = false;
        } catch (e) {
          JSCompiler_inline_result = true;
        }
        if (JSCompiler_inline_result) {
          JSCompiler_inline_result = console;
          var JSCompiler_temp_const = JSCompiler_inline_result.error;
          var JSCompiler_inline_result$jscomp$0 = "function" === typeof Symbol && Symbol.toStringTag && value[Symbol.toStringTag] || value.constructor.name || "Object";
          JSCompiler_temp_const.call(
            JSCompiler_inline_result,
            "The provided key is an unsupported type %s. This value must be coerced to a string before using it here.",
            JSCompiler_inline_result$jscomp$0
          );
          return testStringCoercion(value);
        }
      }
      function getTaskName(type) {
        if (type === REACT_FRAGMENT_TYPE) return "<>";
        if ("object" === typeof type && null !== type && type.$$typeof === REACT_LAZY_TYPE)
          return "<...>";
        try {
          var name = getComponentNameFromType(type);
          return name ? "<" + name + ">" : "<...>";
        } catch (x) {
          return "<...>";
        }
      }
      function getOwner() {
        var dispatcher = ReactSharedInternals.A;
        return null === dispatcher ? null : dispatcher.getOwner();
      }
      function UnknownOwner() {
        return Error("react-stack-top-frame");
      }
      function hasValidKey(config) {
        if (hasOwnProperty2.call(config, "key")) {
          var getter = Object.getOwnPropertyDescriptor(config, "key").get;
          if (getter && getter.isReactWarning) return false;
        }
        return void 0 !== config.key;
      }
      function defineKeyPropWarningGetter(props, displayName) {
        function warnAboutAccessingKey() {
          specialPropKeyWarningShown || (specialPropKeyWarningShown = true, console.error(
            "%s: `key` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://react.dev/link/special-props)",
            displayName
          ));
        }
        warnAboutAccessingKey.isReactWarning = true;
        Object.defineProperty(props, "key", {
          get: warnAboutAccessingKey,
          configurable: true
        });
      }
      function elementRefGetterWithDeprecationWarning() {
        var componentName = getComponentNameFromType(this.type);
        didWarnAboutElementRef[componentName] || (didWarnAboutElementRef[componentName] = true, console.error(
          "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release."
        ));
        componentName = this.props.ref;
        return void 0 !== componentName ? componentName : null;
      }
      function ReactElement(type, key, props, owner, debugStack, debugTask) {
        var refProp = props.ref;
        type = {
          $$typeof: REACT_ELEMENT_TYPE,
          type,
          key,
          props,
          _owner: owner
        };
        null !== (void 0 !== refProp ? refProp : null) ? Object.defineProperty(type, "ref", {
          enumerable: false,
          get: elementRefGetterWithDeprecationWarning
        }) : Object.defineProperty(type, "ref", { enumerable: false, value: null });
        type._store = {};
        Object.defineProperty(type._store, "validated", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: 0
        });
        Object.defineProperty(type, "_debugInfo", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: null
        });
        Object.defineProperty(type, "_debugStack", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugStack
        });
        Object.defineProperty(type, "_debugTask", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugTask
        });
        Object.freeze && (Object.freeze(type.props), Object.freeze(type));
        return type;
      }
      function jsxDEVImpl(type, config, maybeKey, isStaticChildren, debugStack, debugTask) {
        var children = config.children;
        if (void 0 !== children)
          if (isStaticChildren)
            if (isArrayImpl(children)) {
              for (isStaticChildren = 0; isStaticChildren < children.length; isStaticChildren++)
                validateChildKeys(children[isStaticChildren]);
              Object.freeze && Object.freeze(children);
            } else
              console.error(
                "React.jsx: Static children should always be an array. You are likely explicitly calling React.jsxs or React.jsxDEV. Use the Babel transform instead."
              );
          else validateChildKeys(children);
        if (hasOwnProperty2.call(config, "key")) {
          children = getComponentNameFromType(type);
          var keys = Object.keys(config).filter(function(k) {
            return "key" !== k;
          });
          isStaticChildren = 0 < keys.length ? "{key: someKey, " + keys.join(": ..., ") + ": ...}" : "{key: someKey}";
          didWarnAboutKeySpread[children + isStaticChildren] || (keys = 0 < keys.length ? "{" + keys.join(": ..., ") + ": ...}" : "{}", console.error(
            'A props object containing a "key" prop is being spread into JSX:\n  let props = %s;\n  <%s {...props} />\nReact keys must be passed directly to JSX without using spread:\n  let props = %s;\n  <%s key={someKey} {...props} />',
            isStaticChildren,
            children,
            keys,
            children
          ), didWarnAboutKeySpread[children + isStaticChildren] = true);
        }
        children = null;
        void 0 !== maybeKey && (checkKeyStringCoercion(maybeKey), children = "" + maybeKey);
        hasValidKey(config) && (checkKeyStringCoercion(config.key), children = "" + config.key);
        if ("key" in config) {
          maybeKey = {};
          for (var propName in config)
            "key" !== propName && (maybeKey[propName] = config[propName]);
        } else maybeKey = config;
        children && defineKeyPropWarningGetter(
          maybeKey,
          "function" === typeof type ? type.displayName || type.name || "Unknown" : type
        );
        return ReactElement(
          type,
          children,
          maybeKey,
          getOwner(),
          debugStack,
          debugTask
        );
      }
      function validateChildKeys(node) {
        isValidElement(node) ? node._store && (node._store.validated = 1) : "object" === typeof node && null !== node && node.$$typeof === REACT_LAZY_TYPE && ("fulfilled" === node._payload.status ? isValidElement(node._payload.value) && node._payload.value._store && (node._payload.value._store.validated = 1) : node._store && (node._store.validated = 1));
      }
      function isValidElement(object) {
        return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
      }
      var React9 = require_react(), REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element"), REACT_PORTAL_TYPE = Symbol.for("react.portal"), REACT_FRAGMENT_TYPE = Symbol.for("react.fragment"), REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode"), REACT_PROFILER_TYPE = Symbol.for("react.profiler"), REACT_CONSUMER_TYPE = Symbol.for("react.consumer"), REACT_CONTEXT_TYPE = Symbol.for("react.context"), REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref"), REACT_SUSPENSE_TYPE = Symbol.for("react.suspense"), REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list"), REACT_MEMO_TYPE = Symbol.for("react.memo"), REACT_LAZY_TYPE = Symbol.for("react.lazy"), REACT_ACTIVITY_TYPE = Symbol.for("react.activity"), REACT_CLIENT_REFERENCE = Symbol.for("react.client.reference"), ReactSharedInternals = React9.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, hasOwnProperty2 = Object.prototype.hasOwnProperty, isArrayImpl = Array.isArray, createTask = console.createTask ? console.createTask : function() {
        return null;
      };
      React9 = {
        react_stack_bottom_frame: function(callStackForError) {
          return callStackForError();
        }
      };
      var specialPropKeyWarningShown;
      var didWarnAboutElementRef = {};
      var unknownOwnerDebugStack = React9.react_stack_bottom_frame.bind(
        React9,
        UnknownOwner
      )();
      var unknownOwnerDebugTask = createTask(getTaskName(UnknownOwner));
      var didWarnAboutKeySpread = {};
      exports.Fragment = REACT_FRAGMENT_TYPE;
      exports.jsx = function(type, config, maybeKey) {
        var trackActualOwner = 1e4 > ReactSharedInternals.recentlyCreatedOwnerStacks++;
        return jsxDEVImpl(
          type,
          config,
          maybeKey,
          false,
          trackActualOwner ? Error("react-stack-top-frame") : unknownOwnerDebugStack,
          trackActualOwner ? createTask(getTaskName(type)) : unknownOwnerDebugTask
        );
      };
      exports.jsxs = function(type, config, maybeKey) {
        var trackActualOwner = 1e4 > ReactSharedInternals.recentlyCreatedOwnerStacks++;
        return jsxDEVImpl(
          type,
          config,
          maybeKey,
          true,
          trackActualOwner ? Error("react-stack-top-frame") : unknownOwnerDebugStack,
          trackActualOwner ? createTask(getTaskName(type)) : unknownOwnerDebugTask
        );
      };
    }();
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/jsx-runtime.js
var require_jsx_runtime = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/jsx-runtime.js"(exports, module) {
    "use strict";
    if (process.env.NODE_ENV === "production") {
      module.exports = require_react_jsx_runtime_production();
    } else {
      module.exports = require_react_jsx_runtime_development();
    }
  }
});

// ../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/cjs/react-dom.production.js
var require_react_dom_production = __commonJS({
  "../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/cjs/react-dom.production.js"(exports) {
    "use strict";
    var React9 = require_react();
    function formatProdErrorMessage(code) {
      var url2 = "https://react.dev/errors/" + code;
      if (1 < arguments.length) {
        url2 += "?args[]=" + encodeURIComponent(arguments[1]);
        for (var i = 2; i < arguments.length; i++)
          url2 += "&args[]=" + encodeURIComponent(arguments[i]);
      }
      return "Minified React error #" + code + "; visit " + url2 + " for the full message or use the non-minified dev environment for full errors and additional helpful warnings.";
    }
    function noop2() {
    }
    var Internals = {
      d: {
        f: noop2,
        r: function() {
          throw Error(formatProdErrorMessage(522));
        },
        D: noop2,
        C: noop2,
        L: noop2,
        m: noop2,
        X: noop2,
        S: noop2,
        M: noop2
      },
      p: 0,
      findDOMNode: null
    };
    var REACT_PORTAL_TYPE = Symbol.for("react.portal");
    function createPortal$1(children, containerInfo, implementation) {
      var key = 3 < arguments.length && void 0 !== arguments[3] ? arguments[3] : null;
      return {
        $$typeof: REACT_PORTAL_TYPE,
        key: null == key ? null : "" + key,
        children,
        containerInfo,
        implementation
      };
    }
    var ReactSharedInternals = React9.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    function getCrossOriginStringAs(as, input) {
      if ("font" === as) return "";
      if ("string" === typeof input)
        return "use-credentials" === input ? input : "";
    }
    exports.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = Internals;
    exports.createPortal = function(children, container) {
      var key = 2 < arguments.length && void 0 !== arguments[2] ? arguments[2] : null;
      if (!container || 1 !== container.nodeType && 9 !== container.nodeType && 11 !== container.nodeType)
        throw Error(formatProdErrorMessage(299));
      return createPortal$1(children, container, null, key);
    };
    exports.flushSync = function(fn) {
      var previousTransition = ReactSharedInternals.T, previousUpdatePriority = Internals.p;
      try {
        if (ReactSharedInternals.T = null, Internals.p = 2, fn) return fn();
      } finally {
        ReactSharedInternals.T = previousTransition, Internals.p = previousUpdatePriority, Internals.d.f();
      }
    };
    exports.preconnect = function(href, options) {
      "string" === typeof href && (options ? (options = options.crossOrigin, options = "string" === typeof options ? "use-credentials" === options ? options : "" : void 0) : options = null, Internals.d.C(href, options));
    };
    exports.prefetchDNS = function(href) {
      "string" === typeof href && Internals.d.D(href);
    };
    exports.preinit = function(href, options) {
      if ("string" === typeof href && options && "string" === typeof options.as) {
        var as = options.as, crossOrigin = getCrossOriginStringAs(as, options.crossOrigin), integrity = "string" === typeof options.integrity ? options.integrity : void 0, fetchPriority = "string" === typeof options.fetchPriority ? options.fetchPriority : void 0;
        "style" === as ? Internals.d.S(
          href,
          "string" === typeof options.precedence ? options.precedence : void 0,
          {
            crossOrigin,
            integrity,
            fetchPriority
          }
        ) : "script" === as && Internals.d.X(href, {
          crossOrigin,
          integrity,
          fetchPriority,
          nonce: "string" === typeof options.nonce ? options.nonce : void 0
        });
      }
    };
    exports.preinitModule = function(href, options) {
      if ("string" === typeof href)
        if ("object" === typeof options && null !== options) {
          if (null == options.as || "script" === options.as) {
            var crossOrigin = getCrossOriginStringAs(
              options.as,
              options.crossOrigin
            );
            Internals.d.M(href, {
              crossOrigin,
              integrity: "string" === typeof options.integrity ? options.integrity : void 0,
              nonce: "string" === typeof options.nonce ? options.nonce : void 0
            });
          }
        } else null == options && Internals.d.M(href);
    };
    exports.preload = function(href, options) {
      if ("string" === typeof href && "object" === typeof options && null !== options && "string" === typeof options.as) {
        var as = options.as, crossOrigin = getCrossOriginStringAs(as, options.crossOrigin);
        Internals.d.L(href, as, {
          crossOrigin,
          integrity: "string" === typeof options.integrity ? options.integrity : void 0,
          nonce: "string" === typeof options.nonce ? options.nonce : void 0,
          type: "string" === typeof options.type ? options.type : void 0,
          fetchPriority: "string" === typeof options.fetchPriority ? options.fetchPriority : void 0,
          referrerPolicy: "string" === typeof options.referrerPolicy ? options.referrerPolicy : void 0,
          imageSrcSet: "string" === typeof options.imageSrcSet ? options.imageSrcSet : void 0,
          imageSizes: "string" === typeof options.imageSizes ? options.imageSizes : void 0,
          media: "string" === typeof options.media ? options.media : void 0
        });
      }
    };
    exports.preloadModule = function(href, options) {
      if ("string" === typeof href)
        if (options) {
          var crossOrigin = getCrossOriginStringAs(options.as, options.crossOrigin);
          Internals.d.m(href, {
            as: "string" === typeof options.as && "script" !== options.as ? options.as : void 0,
            crossOrigin,
            integrity: "string" === typeof options.integrity ? options.integrity : void 0
          });
        } else Internals.d.m(href);
    };
    exports.requestFormReset = function(form) {
      Internals.d.r(form);
    };
    exports.unstable_batchedUpdates = function(fn, a) {
      return fn(a);
    };
    exports.useFormState = function(action, initialState, permalink) {
      return ReactSharedInternals.H.useFormState(action, initialState, permalink);
    };
    exports.useFormStatus = function() {
      return ReactSharedInternals.H.useHostTransitionStatus();
    };
    exports.version = "19.2.8";
  }
});

// ../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/cjs/react-dom.development.js
var require_react_dom_development = __commonJS({
  "../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/cjs/react-dom.development.js"(exports) {
    "use strict";
    "production" !== process.env.NODE_ENV && function() {
      function noop2() {
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function createPortal$1(children, containerInfo, implementation) {
        var key = 3 < arguments.length && void 0 !== arguments[3] ? arguments[3] : null;
        try {
          testStringCoercion(key);
          var JSCompiler_inline_result = false;
        } catch (e) {
          JSCompiler_inline_result = true;
        }
        JSCompiler_inline_result && (console.error(
          "The provided key is an unsupported type %s. This value must be coerced to a string before using it here.",
          "function" === typeof Symbol && Symbol.toStringTag && key[Symbol.toStringTag] || key.constructor.name || "Object"
        ), testStringCoercion(key));
        return {
          $$typeof: REACT_PORTAL_TYPE,
          key: null == key ? null : "" + key,
          children,
          containerInfo,
          implementation
        };
      }
      function getCrossOriginStringAs(as, input) {
        if ("font" === as) return "";
        if ("string" === typeof input)
          return "use-credentials" === input ? input : "";
      }
      function getValueDescriptorExpectingObjectForWarning(thing) {
        return null === thing ? "`null`" : void 0 === thing ? "`undefined`" : "" === thing ? "an empty string" : 'something with type "' + typeof thing + '"';
      }
      function getValueDescriptorExpectingEnumForWarning(thing) {
        return null === thing ? "`null`" : void 0 === thing ? "`undefined`" : "" === thing ? "an empty string" : "string" === typeof thing ? JSON.stringify(thing) : "number" === typeof thing ? "`" + thing + "`" : 'something with type "' + typeof thing + '"';
      }
      function resolveDispatcher() {
        var dispatcher = ReactSharedInternals.H;
        null === dispatcher && console.error(
          "Invalid hook call. Hooks can only be called inside of the body of a function component. This could happen for one of the following reasons:\n1. You might have mismatching versions of React and the renderer (such as React DOM)\n2. You might be breaking the Rules of Hooks\n3. You might have more than one copy of React in the same app\nSee https://react.dev/link/invalid-hook-call for tips about how to debug and fix this problem."
        );
        return dispatcher;
      }
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart(Error());
      var React9 = require_react(), Internals = {
        d: {
          f: noop2,
          r: function() {
            throw Error(
              "Invalid form element. requestFormReset must be passed a form that was rendered by React."
            );
          },
          D: noop2,
          C: noop2,
          L: noop2,
          m: noop2,
          X: noop2,
          S: noop2,
          M: noop2
        },
        p: 0,
        findDOMNode: null
      }, REACT_PORTAL_TYPE = Symbol.for("react.portal"), ReactSharedInternals = React9.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      "function" === typeof Map && null != Map.prototype && "function" === typeof Map.prototype.forEach && "function" === typeof Set && null != Set.prototype && "function" === typeof Set.prototype.clear && "function" === typeof Set.prototype.forEach || console.error(
        "React depends on Map and Set built-in types. Make sure that you load a polyfill in older browsers. https://reactjs.org/link/react-polyfills"
      );
      exports.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = Internals;
      exports.createPortal = function(children, container) {
        var key = 2 < arguments.length && void 0 !== arguments[2] ? arguments[2] : null;
        if (!container || 1 !== container.nodeType && 9 !== container.nodeType && 11 !== container.nodeType)
          throw Error("Target container is not a DOM element.");
        return createPortal$1(children, container, null, key);
      };
      exports.flushSync = function(fn) {
        var previousTransition = ReactSharedInternals.T, previousUpdatePriority = Internals.p;
        try {
          if (ReactSharedInternals.T = null, Internals.p = 2, fn)
            return fn();
        } finally {
          ReactSharedInternals.T = previousTransition, Internals.p = previousUpdatePriority, Internals.d.f() && console.error(
            "flushSync was called from inside a lifecycle method. React cannot flush when React is already rendering. Consider moving this call to a scheduler task or micro task."
          );
        }
      };
      exports.preconnect = function(href, options) {
        "string" === typeof href && href ? null != options && "object" !== typeof options ? console.error(
          "ReactDOM.preconnect(): Expected the `options` argument (second) to be an object but encountered %s instead. The only supported option at this time is `crossOrigin` which accepts a string.",
          getValueDescriptorExpectingEnumForWarning(options)
        ) : null != options && "string" !== typeof options.crossOrigin && console.error(
          "ReactDOM.preconnect(): Expected the `crossOrigin` option (second argument) to be a string but encountered %s instead. Try removing this option or passing a string value instead.",
          getValueDescriptorExpectingObjectForWarning(options.crossOrigin)
        ) : console.error(
          "ReactDOM.preconnect(): Expected the `href` argument (first) to be a non-empty string but encountered %s instead.",
          getValueDescriptorExpectingObjectForWarning(href)
        );
        "string" === typeof href && (options ? (options = options.crossOrigin, options = "string" === typeof options ? "use-credentials" === options ? options : "" : void 0) : options = null, Internals.d.C(href, options));
      };
      exports.prefetchDNS = function(href) {
        if ("string" !== typeof href || !href)
          console.error(
            "ReactDOM.prefetchDNS(): Expected the `href` argument (first) to be a non-empty string but encountered %s instead.",
            getValueDescriptorExpectingObjectForWarning(href)
          );
        else if (1 < arguments.length) {
          var options = arguments[1];
          "object" === typeof options && options.hasOwnProperty("crossOrigin") ? console.error(
            "ReactDOM.prefetchDNS(): Expected only one argument, `href`, but encountered %s as a second argument instead. This argument is reserved for future options and is currently disallowed. It looks like the you are attempting to set a crossOrigin property for this DNS lookup hint. Browsers do not perform DNS queries using CORS and setting this attribute on the resource hint has no effect. Try calling ReactDOM.prefetchDNS() with just a single string argument, `href`.",
            getValueDescriptorExpectingEnumForWarning(options)
          ) : console.error(
            "ReactDOM.prefetchDNS(): Expected only one argument, `href`, but encountered %s as a second argument instead. This argument is reserved for future options and is currently disallowed. Try calling ReactDOM.prefetchDNS() with just a single string argument, `href`.",
            getValueDescriptorExpectingEnumForWarning(options)
          );
        }
        "string" === typeof href && Internals.d.D(href);
      };
      exports.preinit = function(href, options) {
        "string" === typeof href && href ? null == options || "object" !== typeof options ? console.error(
          "ReactDOM.preinit(): Expected the `options` argument (second) to be an object with an `as` property describing the type of resource to be preinitialized but encountered %s instead.",
          getValueDescriptorExpectingEnumForWarning(options)
        ) : "style" !== options.as && "script" !== options.as && console.error(
          'ReactDOM.preinit(): Expected the `as` property in the `options` argument (second) to contain a valid value describing the type of resource to be preinitialized but encountered %s instead. Valid values for `as` are "style" and "script".',
          getValueDescriptorExpectingEnumForWarning(options.as)
        ) : console.error(
          "ReactDOM.preinit(): Expected the `href` argument (first) to be a non-empty string but encountered %s instead.",
          getValueDescriptorExpectingObjectForWarning(href)
        );
        if ("string" === typeof href && options && "string" === typeof options.as) {
          var as = options.as, crossOrigin = getCrossOriginStringAs(as, options.crossOrigin), integrity = "string" === typeof options.integrity ? options.integrity : void 0, fetchPriority = "string" === typeof options.fetchPriority ? options.fetchPriority : void 0;
          "style" === as ? Internals.d.S(
            href,
            "string" === typeof options.precedence ? options.precedence : void 0,
            {
              crossOrigin,
              integrity,
              fetchPriority
            }
          ) : "script" === as && Internals.d.X(href, {
            crossOrigin,
            integrity,
            fetchPriority,
            nonce: "string" === typeof options.nonce ? options.nonce : void 0
          });
        }
      };
      exports.preinitModule = function(href, options) {
        var encountered = "";
        "string" === typeof href && href || (encountered += " The `href` argument encountered was " + getValueDescriptorExpectingObjectForWarning(href) + ".");
        void 0 !== options && "object" !== typeof options ? encountered += " The `options` argument encountered was " + getValueDescriptorExpectingObjectForWarning(options) + "." : options && "as" in options && "script" !== options.as && (encountered += " The `as` option encountered was " + getValueDescriptorExpectingEnumForWarning(options.as) + ".");
        if (encountered)
          console.error(
            "ReactDOM.preinitModule(): Expected up to two arguments, a non-empty `href` string and, optionally, an `options` object with a valid `as` property.%s",
            encountered
          );
        else
          switch (encountered = options && "string" === typeof options.as ? options.as : "script", encountered) {
            case "script":
              break;
            default:
              encountered = getValueDescriptorExpectingEnumForWarning(encountered), console.error(
                'ReactDOM.preinitModule(): Currently the only supported "as" type for this function is "script" but received "%s" instead. This warning was generated for `href` "%s". In the future other module types will be supported, aligning with the import-attributes proposal. Learn more here: (https://github.com/tc39/proposal-import-attributes)',
                encountered,
                href
              );
          }
        if ("string" === typeof href)
          if ("object" === typeof options && null !== options) {
            if (null == options.as || "script" === options.as)
              encountered = getCrossOriginStringAs(
                options.as,
                options.crossOrigin
              ), Internals.d.M(href, {
                crossOrigin: encountered,
                integrity: "string" === typeof options.integrity ? options.integrity : void 0,
                nonce: "string" === typeof options.nonce ? options.nonce : void 0
              });
          } else null == options && Internals.d.M(href);
      };
      exports.preload = function(href, options) {
        var encountered = "";
        "string" === typeof href && href || (encountered += " The `href` argument encountered was " + getValueDescriptorExpectingObjectForWarning(href) + ".");
        null == options || "object" !== typeof options ? encountered += " The `options` argument encountered was " + getValueDescriptorExpectingObjectForWarning(options) + "." : "string" === typeof options.as && options.as || (encountered += " The `as` option encountered was " + getValueDescriptorExpectingObjectForWarning(options.as) + ".");
        encountered && console.error(
          'ReactDOM.preload(): Expected two arguments, a non-empty `href` string and an `options` object with an `as` property valid for a `<link rel="preload" as="..." />` tag.%s',
          encountered
        );
        if ("string" === typeof href && "object" === typeof options && null !== options && "string" === typeof options.as) {
          encountered = options.as;
          var crossOrigin = getCrossOriginStringAs(
            encountered,
            options.crossOrigin
          );
          Internals.d.L(href, encountered, {
            crossOrigin,
            integrity: "string" === typeof options.integrity ? options.integrity : void 0,
            nonce: "string" === typeof options.nonce ? options.nonce : void 0,
            type: "string" === typeof options.type ? options.type : void 0,
            fetchPriority: "string" === typeof options.fetchPriority ? options.fetchPriority : void 0,
            referrerPolicy: "string" === typeof options.referrerPolicy ? options.referrerPolicy : void 0,
            imageSrcSet: "string" === typeof options.imageSrcSet ? options.imageSrcSet : void 0,
            imageSizes: "string" === typeof options.imageSizes ? options.imageSizes : void 0,
            media: "string" === typeof options.media ? options.media : void 0
          });
        }
      };
      exports.preloadModule = function(href, options) {
        var encountered = "";
        "string" === typeof href && href || (encountered += " The `href` argument encountered was " + getValueDescriptorExpectingObjectForWarning(href) + ".");
        void 0 !== options && "object" !== typeof options ? encountered += " The `options` argument encountered was " + getValueDescriptorExpectingObjectForWarning(options) + "." : options && "as" in options && "string" !== typeof options.as && (encountered += " The `as` option encountered was " + getValueDescriptorExpectingObjectForWarning(options.as) + ".");
        encountered && console.error(
          'ReactDOM.preloadModule(): Expected two arguments, a non-empty `href` string and, optionally, an `options` object with an `as` property valid for a `<link rel="modulepreload" as="..." />` tag.%s',
          encountered
        );
        "string" === typeof href && (options ? (encountered = getCrossOriginStringAs(
          options.as,
          options.crossOrigin
        ), Internals.d.m(href, {
          as: "string" === typeof options.as && "script" !== options.as ? options.as : void 0,
          crossOrigin: encountered,
          integrity: "string" === typeof options.integrity ? options.integrity : void 0
        })) : Internals.d.m(href));
      };
      exports.requestFormReset = function(form) {
        Internals.d.r(form);
      };
      exports.unstable_batchedUpdates = function(fn, a) {
        return fn(a);
      };
      exports.useFormState = function(action, initialState, permalink) {
        return resolveDispatcher().useFormState(action, initialState, permalink);
      };
      exports.useFormStatus = function() {
        return resolveDispatcher().useHostTransitionStatus();
      };
      exports.version = "19.2.8";
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop(Error());
    }();
  }
});

// ../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/index.js
var require_react_dom = __commonJS({
  "../../../node_modules/.pnpm/react-dom@19.2.8_react@19.2.8/node_modules/react-dom/index.js"(exports, module) {
    "use strict";
    function checkDCE() {
      if (typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ === "undefined" || typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE !== "function") {
        return;
      }
      if (process.env.NODE_ENV !== "production") {
        throw new Error("^_^");
      }
      try {
        __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(checkDCE);
      } catch (err) {
        console.error(err);
      }
    }
    if (process.env.NODE_ENV === "production") {
      checkDCE();
      module.exports = require_react_dom_production();
    } else {
      module.exports = require_react_dom_development();
    }
  }
});

// ../web-app/src/wasm/loader.ts
function resolveWasmArtifact(module) {
  return WASM_ARTIFACT_ALIASES[module] ?? module;
}
async function instantiateArtifact(artifact, callbacks) {
  const wasmModule = await import(
    /* @vite-ignore */
    `${"/"}wasm/${artifact}.js`
  );
  callbacks?.onProgress?.(50);
  await wasmModule.default();
  callbacks?.onProgress?.(90);
  return wasmModule;
}
async function loadWasmModule(module, callbacks) {
  const key = resolveWasmArtifact(module);
  const cached = instances.get(key);
  if (cached) return cached;
  if (states.get(key) === "loading") {
    return new Promise((resolve, reject) => {
      const check = setInterval(() => {
        const state2 = states.get(key);
        if (state2 === "ready") {
          clearInterval(check);
          resolve(instances.get(key));
        } else if (state2 === "error") {
          clearInterval(check);
          reject(new Error(`WASM module ${key} failed to load`));
        }
      }, 100);
    });
  }
  states.set(key, "loading");
  callbacks?.onProgress?.(10);
  try {
    let wasmModule;
    try {
      wasmModule = await instantiateArtifact(key, callbacks);
    } catch (primaryError) {
      if (key === module) throw primaryError;
      console.warn(`[wasm] ${key} \u4EA7\u7269\u52A0\u8F7D\u5931\u8D25\uFF0C\u56DE\u9000 ${module} \u91CD\u8BD5:`, primaryError);
      wasmModule = await instantiateArtifact(module, callbacks);
    }
    instances.set(key, wasmModule);
    states.set(key, "ready");
    callbacks?.onProgress?.(100);
    return wasmModule;
  } catch (error) {
    states.set(key, "error");
    const err = error instanceof Error ? error : new Error(String(error));
    callbacks?.onError?.(err);
    throw err;
  }
}
var instances, states, WASM_ARTIFACT_ALIASES;
var init_loader = __esm({
  "../web-app/src/wasm/loader.ts"() {
    "use strict";
    instances = /* @__PURE__ */ new Map();
    states = /* @__PURE__ */ new Map();
    WASM_ARTIFACT_ALIASES = {
      "damage-core": "battle-core"
    };
  }
});

// ../web-app/src/wasm/battleCore.ts
var battleCore_exports = {};
__export(battleCore_exports, {
  __setBattleWasmForTests: () => __setBattleWasmForTests,
  advisorContext: () => advisorContext,
  battleApplyProtocolTruth: () => battleApplyProtocolTruth,
  battleCurrentSnapshot: () => battleCurrentSnapshot,
  battleEnd: () => battleEnd,
  battleEnemyActionValues: () => battleEnemyActionValues,
  battleEnemyBeliefSummary: () => battleEnemyBeliefSummary,
  battleEnemyModelSummary: () => battleEnemyModelSummary,
  battleEnemyPredictionSummary: () => battleEnemyPredictionSummary,
  battleInitialLives: () => battleInitialLives,
  battleObserveEnemyEvent: () => battleObserveEnemyEvent,
  battleOverrideState: () => battleOverrideState,
  battlePoisonProbe: () => battlePoisonProbe,
  battlePrepareTurn: () => battlePrepareTurn,
  battlePreviewCounterDamage: () => battlePreviewCounterDamage,
  battlePreviewDamageBetween: () => battlePreviewDamageBetween,
  battlePreviewSkillDamages: () => battlePreviewSkillDamages,
  battlePreviewSkillVariants: () => battlePreviewSkillVariants,
  battleRankEnemySkillCandidates: () => battleRankEnemySkillCandidates,
  battleReadFieldState: () => battleReadFieldState,
  battleResetEnemyBeliefs: () => battleResetEnemyBeliefs,
  battleResolveEvolution: () => battleResolveEvolution2,
  battleResolveSkillReselect: () => battleResolveSkillReselect2,
  battleResolveSwitch: () => battleResolveSwitch2,
  battleSimulateMatchup: () => battleSimulateMatchup,
  battleSkillBoard: () => battleSkillBoard,
  battleSpeedLine: () => battleSpeedLine,
  battleStart: () => battleStart,
  battleStep: () => battleStep,
  battleStepBoth: () => battleStepBoth2,
  deepDecisionValidate: () => deepDecisionValidate,
  encodeBattleStateFeatures: () => encodeBattleStateFeatures,
  ensureAdvisorCellNet: () => ensureAdvisorCellNet,
  ensureAdvisorLeafNet: () => ensureAdvisorLeafNet,
  ensureOpponentValueNet: () => ensureOpponentValueNet,
  exportExperienceRecords: () => exportExperienceRecords,
  getChoiceDescription: () => getChoiceDescription,
  initBattleWasm: () => initBattleWasm,
  isAdvisorCellNetLoaded: () => isAdvisorCellNetLoaded,
  isAdvisorLeafNetLoaded: () => isAdvisorLeafNetLoaded,
  isBattleWasmReady: () => isBattleWasmReady,
  isChoiceSkill: () => isChoiceSkill,
  isOpponentValueNetLoaded: () => isOpponentValueNetLoaded,
  koTurnsWithFocus: () => koTurnsWithFocus,
  loadExperienceRecords: () => loadExperienceRecords,
  mergeExperienceRecords: () => mergeExperienceRecords,
  normalizeTradToSimp: () => normalizeTradToSimp2,
  replaceRuntimeSkill: () => replaceRuntimeSkill2,
  roundAssemblyAction: () => roundAssemblyAction,
  roundAssemblyBoundary: () => roundAssemblyBoundary,
  roundAssemblyDeriveAction: () => roundAssemblyDeriveAction,
  roundAssemblyPoll: () => roundAssemblyPoll,
  roundAssemblyReset: () => roundAssemblyReset,
  roundAssemblyState: () => roundAssemblyState,
  searchActionStatsOnSession: () => searchActionStatsOnSession,
  searchBestAction: () => searchBestAction,
  searchBestActionOnSession: () => searchBestActionOnSession,
  sessionAdvice: () => sessionAdvice,
  upsertSidePet: () => upsertSidePet
});
function isBattleWasmReady() {
  return battleReady;
}
async function initBattleWasm(callbacks) {
  if (battleReady) return true;
  try {
    wasmExports = await loadWasmModule("battle-core", callbacks);
    battleReady = true;
    void ensureOpponentValueNet();
    void ensureAdvisorCellNet();
    void ensureAdvisorLeafNet();
    return true;
  } catch {
    wasmExports = null;
    battleReady = false;
    return false;
  }
}
function ensureOpponentValueNet() {
  if (!opponentValueNetPromise) {
    opponentValueNetPromise = (async () => {
      try {
        if (!battleReady || !wasmExports?.opponent_value_net_load_bytes) return false;
        const resp = await fetch(OPPONENT_VALUE_NET_URL);
        if (!resp.ok) return false;
        const bytes = new Uint8Array(await resp.arrayBuffer());
        return wasmExports.opponent_value_net_load_bytes(bytes);
      } catch {
        return false;
      }
    })();
  }
  return opponentValueNetPromise;
}
function isOpponentValueNetLoaded() {
  try {
    return wasmExports?.opponent_value_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}
async function loadAdvisorNet(url2, loader) {
  try {
    if (!battleReady || !loader) return false;
    const resp = await fetch(url2);
    if (!resp.ok) return false;
    return loader(new Uint8Array(await resp.arrayBuffer()));
  } catch {
    return false;
  }
}
function ensureAdvisorCellNet() {
  if (!advisorCellNetPromise) {
    advisorCellNetPromise = loadAdvisorNet(
      ADVISOR_CELL_NET_URL,
      wasmExports?.advisor_cell_net_load_bytes?.bind(wasmExports)
    );
  }
  return advisorCellNetPromise;
}
function ensureAdvisorLeafNet() {
  if (!advisorLeafNetPromise) {
    advisorLeafNetPromise = loadAdvisorNet(
      ADVISOR_LEAF_NET_URL,
      wasmExports?.advisor_leaf_net_load_bytes?.bind(wasmExports)
    );
  }
  return advisorLeafNetPromise;
}
function isAdvisorCellNetLoaded() {
  try {
    return wasmExports?.advisor_cell_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}
function isAdvisorLeafNetLoaded() {
  try {
    return wasmExports?.advisor_leaf_net_loaded?.() ?? false;
  } catch {
    return false;
  }
}
function __setBattleWasmForTests(exports) {
  if (exports == null) {
    battleReady = false;
    wasmExports = null;
  } else {
    wasmExports = exports;
    battleReady = true;
  }
}
function requireWasm() {
  if (!battleReady || !wasmExports) {
    throw new Error("battle-core WASM not initialized. Call initBattleWasm() first.");
  }
  return wasmExports;
}
function battleApplyProtocolTruth(payloadJson) {
  return String(requireWasm().battle_apply_protocol_truth(payloadJson));
}
function roundAssemblyAction(input) {
  return String(requireWasm().round_assembly_action(JSON.stringify(input)));
}
function roundAssemblyPoll(input) {
  return String(requireWasm().round_assembly_poll(JSON.stringify(input)));
}
function roundAssemblyBoundary(input) {
  return String(requireWasm().round_assembly_boundary(JSON.stringify(input)));
}
function roundAssemblyState() {
  return String(requireWasm().round_assembly_state());
}
function roundAssemblyReset() {
  return String(requireWasm().round_assembly_reset());
}
function roundAssemblyDeriveAction(input) {
  if (!battleReady) return null;
  const fn = wasmExports?.["round_assembly_derive_action"];
  if (typeof fn !== "function") return null;
  try {
    const out = JSON.parse(String(fn(JSON.stringify(input))));
    if (!out || typeof out.counter !== "boolean" || typeof out.countsAsAction !== "boolean") {
      return null;
    }
    return out;
  } catch {
    return null;
  }
}
function battleInitialLives() {
  if (!battleReady) return null;
  const v = wasmExports?.initial_lives?.();
  return typeof v === "number" ? v : null;
}
function parseSnapshot(raw) {
  const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
  return obj;
}
function battleStart(snap, aiGrade = "Standard", ghostJson) {
  return parseSnapshot(requireWasm().battle_start(JSON.stringify(snap), aiGrade, ghostJson));
}
function battleStep(action) {
  return parseSnapshot(requireWasm().battle_step(JSON.stringify(action)));
}
function battlePreviewDamageBetween(snap) {
  const rows = requireWasm().battle_preview_damage_between(JSON.stringify(snap));
  return JSON.parse(rows);
}
function battleStepBoth2(side0Action, side1Action) {
  return parseSnapshot(
    requireWasm().battle_step_both(JSON.stringify(side0Action), JSON.stringify(side1Action))
  );
}
function battlePrepareTurn() {
  try {
    const raw = requireWasm().battle_prepare_turn?.();
    if (!raw) return null;
    return parseSnapshot(raw);
  } catch {
    return null;
  }
}
function battleCurrentSnapshot() {
  try {
    const raw = requireWasm().battle_current_snapshot?.();
    if (!raw) return null;
    return parseSnapshot(raw);
  } catch {
    return null;
  }
}
function loadExperienceRecords(recordsJson) {
  try {
    return requireWasm().load_experience_records(recordsJson) ?? false;
  } catch {
    return false;
  }
}
function mergeExperienceRecords(recordsJson, decayFactor) {
  try {
    return requireWasm().merge_experience_records(recordsJson, decayFactor) ?? false;
  } catch {
    return false;
  }
}
function exportExperienceRecords() {
  try {
    return requireWasm().export_experience_records() ?? "";
  } catch {
    return "";
  }
}
function battleEnd() {
  try {
    return requireWasm().battle_end();
  } catch {
    return false;
  }
}
function battleSimulateMatchup(snap) {
  try {
    const fn = requireWasm().battle_simulate_matchup;
    if (!fn) return null;
    const parsed = JSON.parse(fn(JSON.stringify(snap)));
    return {
      damage: parsed.damage,
      hitCount: parsed.hit_count,
      defenderHp: parsed.defender_hp,
      koHits: parsed.ko_hits,
      damagePercent: parsed.damage_percent
    };
  } catch {
    return null;
  }
}
function encodeBattleStateFeatures(sideIdx = 0) {
  try {
    const fn = requireWasm().encode_state_features;
    if (!fn) return "";
    const raw = fn(sideIdx);
    return typeof raw === "string" ? raw : "";
  } catch {
    return "";
  }
}
function battleResolveSwitch2(petIndex) {
  return parseSnapshot(requireWasm().battle_resolve_switch(petIndex));
}
function battleResolveSkillReselect2(sideIdx, skillIndex) {
  return parseSnapshot(requireWasm().battle_resolve_skill_reselect(sideIdx, skillIndex));
}
function battleResolveEvolution2(sideIdx, choice) {
  return parseSnapshot(requireWasm().battle_resolve_evolution(sideIdx, choice));
}
function isChoiceSkill(skillName) {
  try {
    return requireWasm().is_choice_skill(skillName);
  } catch {
    return false;
  }
}
function getChoiceDescription(skillName, choice) {
  try {
    return requireWasm().get_choice_description?.(skillName, choice) ?? null;
  } catch {
    return null;
  }
}
function searchBestAction(snap, sideIdx, aiGrade = "Free") {
  const raw = requireWasm().search_best_action(JSON.stringify(snap), sideIdx, aiGrade);
  if (raw == null) return null;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
}
function searchBestActionOnSession(sideIdx, aiGrade = "Free") {
  const raw = requireWasm().search_best_action_on_session(sideIdx, aiGrade);
  if (raw == null) return null;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
}
function searchActionStatsOnSession(sideIdx = 0, aiGrade = "Free") {
  try {
    const fn = requireWasm().search_action_stats_on_session;
    if (!fn) return [];
    const raw = fn(sideIdx, aiGrade);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function sessionAdvice() {
  try {
    const fn = requireWasm().session_advice;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}
function battleReadFieldState() {
  try {
    const fn = requireWasm().battle_read_field_state;
    if (!fn) return null;
    const raw = fn();
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}
function battleOverrideState(json) {
  try {
    const fn = requireWasm().battle_override_state;
    if (!fn) return null;
    const raw = fn(json);
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}
function battlePoisonProbe(side, damage) {
  try {
    const fn = requireWasm().battle_poison_probe;
    if (!fn) return null;
    const raw = fn(side, damage);
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}
function battleSkillBoard(side, petIdx) {
  try {
    const fn = requireWasm().battle_skill_board;
    if (!fn) return null;
    const raw = fn(side, petIdx);
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}
function deepDecisionValidate(llmOutput, enginePick, enemyConfigSource) {
  try {
    const fn = requireWasm().deep_decision_validate;
    if (!fn) return null;
    const raw = fn(llmOutput, enginePick, enemyConfigSource);
    if (!raw || typeof raw !== "object") return null;
    return fromWasmValue(raw);
  } catch {
    return null;
  }
}
function fromWasmValue(v) {
  if (v instanceof Map) {
    const o = {};
    for (const [k, val] of v.entries()) o[k] = fromWasmValue(val);
    return o;
  }
  if (Array.isArray(v)) return v.map(fromWasmValue);
  return v;
}
function advisorContext(input) {
  try {
    const fn = requireWasm().advisor_context;
    if (!fn) return null;
    const raw = fn(input);
    return raw && typeof raw === "object" ? raw : null;
  } catch {
    return null;
  }
}
function upsertSidePet(sideIdx, petIdx, petJson) {
  try {
    const fn = requireWasm().upsert_side_pet;
    if (!fn) return null;
    const raw = fn(sideIdx, petIdx, petJson);
    if (raw == null) return null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}
function replaceRuntimeSkill2(sideIdx, petIdx, slotIdx, skillJson) {
  try {
    const fn = requireWasm().replace_runtime_skill;
    if (!fn) return null;
    const raw = fn(sideIdx, petIdx, slotIdx, skillJson);
    if (raw == null) return null;
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}
function battleEnemyModelSummary() {
  try {
    const fn = requireWasm().battle_enemy_model_summary;
    if (!fn) return null;
    const raw = fn();
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}
function battleEnemyPredictionSummary(aiGrade = "Free") {
  try {
    const fn = requireWasm().battle_enemy_prediction_summary;
    if (!fn) return null;
    const raw = fn(aiGrade);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}
function normalizeTradToSimp2(text) {
  try {
    const fn = requireWasm().normalize_trad_to_simp;
    if (!fn) return text;
    return fn(text);
  } catch {
    return text;
  }
}
function battlePreviewSkillDamages(sideIdx) {
  try {
    const fn = requireWasm().battle_preview_skill_damages;
    if (!fn) return [];
    const raw = fn(sideIdx);
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function battlePreviewCounterDamage(sideIdx, power) {
  try {
    const fn = requireWasm().battle_preview_counter_damage;
    if (!fn || power <= 0) return null;
    const raw = fn(sideIdx, power);
    if (!raw || raw === "null") return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function battlePreviewSkillVariants(attackerSide, skillJson, defenseCandidates) {
  try {
    const fn = requireWasm().battle_preview_skill_variants;
    if (!fn) return null;
    const raw = fn(attackerSide, JSON.stringify(skillJson), JSON.stringify(defenseCandidates ?? []));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.ok ? parsed : null;
  } catch {
    return null;
  }
}
function battleRankEnemySkillCandidates(sideIdx, candidates) {
  try {
    const fn = requireWasm().battle_rank_enemy_skill_candidates;
    if (!fn || !Array.isArray(candidates) || candidates.length === 0) return null;
    const raw = fn(sideIdx, JSON.stringify(candidates));
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}
function battleSpeedLine(sideIdx) {
  try {
    const fn = requireWasm().battle_speed_line;
    if (!fn) return null;
    const raw = fn(sideIdx);
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : null;
  } catch {
    return null;
  }
}
function battleEnemyActionValues() {
  try {
    const fn = requireWasm().battle_enemy_action_values;
    if (!fn) return null;
    const raw = fn();
    if (!raw || raw === "null") return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.ok ? parsed : null;
  } catch {
    return null;
  }
}
function battleObserveEnemyEvent(eventJson) {
  try {
    const fn = requireWasm().battle_observe_enemy_event;
    if (!fn) return null;
    return JSON.parse(fn(eventJson));
  } catch {
    return null;
  }
}
function battleResetEnemyBeliefs() {
  try {
    const fn = requireWasm().battle_reset_enemy_beliefs;
    if (!fn) return false;
    return fn();
  } catch {
    return false;
  }
}
function koTurnsWithFocus(bestDamage, defenderHp, energyCost) {
  try {
    const fn = requireWasm().ko_turns_with_focus;
    if (!fn) return null;
    return fn(bestDamage, defenderHp, energyCost);
  } catch {
    return null;
  }
}
function battleEnemyBeliefSummary(sideIdx, petSlot) {
  try {
    const fn = requireWasm().battle_enemy_belief_summary;
    if (!fn) return null;
    const parsed = JSON.parse(fn(sideIdx, petSlot));
    if (!parsed || typeof parsed !== "object" || !("has_belief" in parsed)) return null;
    const rec = parsed;
    return {
      ...rec,
      configs: rec.configs ?? null
    };
  } catch {
    return null;
  }
}
var wasmExports, battleReady, OPPONENT_VALUE_NET_URL, opponentValueNetPromise, ADVISOR_CELL_NET_URL, ADVISOR_LEAF_NET_URL, advisorCellNetPromise, advisorLeafNetPromise;
var init_battleCore = __esm({
  "../web-app/src/wasm/battleCore.ts"() {
    "use strict";
    init_loader();
    wasmExports = null;
    battleReady = false;
    OPPONENT_VALUE_NET_URL = `${"/"}models/value_net_v2_3008.onnx`;
    opponentValueNetPromise = null;
    ADVISOR_CELL_NET_URL = `${"/"}models/value_net_v2_3008_observed_cell.onnx`;
    ADVISOR_LEAF_NET_URL = `${"/"}models/value_net_v2_3008_observed.onnx`;
    advisorCellNetPromise = null;
    advisorLeafNetPromise = null;
  }
});

// smoke_f40f41.ts
import * as assert from "node:assert";

// smoke_9a_stubs/tauri_core.mjs
var handler = null;
async function invoke(cmd, args) {
  return handler ? await handler(cmd, args) : "";
}

// src/lib/assistantViewMode.ts
var state = {
  epochHighWater: 0,
  epochAtBattleStart: 0,
  saw0x130b: false,
  roundsClosed: 0,
  identityVerdict: null,
  override: null,
  locked: false
};
function resetViewModeForNewBattle() {
  state.epochAtBattleStart = state.epochHighWater;
  state.saw0x130b = false;
  state.identityVerdict = null;
  state.roundsClosed = 0;
  state.override = null;
  state.locked = false;
}

// src/lib/assistantIdentityProbe.ts
init_tauri_event();

// smoke_9a_stubs/assistantCapture.mjs
async function captureWindowRegions() {
  return { width: 1920, height: 1200, regions: [] };
}
function diagLog(_scope, _message) {
}

// src/lib/protocolFeed.ts
init_tauri_event();

// src/lib/assistantProtocolSeam.ts
var lastStarterLineup = null;
var STARTER_LINEUP_FRESH_MS = 15 * 6e4;
var myWhitelist = null;
var enemyWhitelist = null;
var tWallUsec = null;
var turnHint = null;
var status = "idle";
var degradedReason = null;
function getProtocolSnapshot() {
  return { myWhitelist, enemyWhitelist, tWallUsec, turnHint, starterLineupAt: lastStarterLineup ? lastStarterLineup.tWallUsec / 1e3 : null, status, degradedReason };
}
function getRecognitionWhitelist() {
  return { my: myWhitelist, enemy: enemyWhitelist };
}

// src/lib/assistantIdentityProbe.ts
var probedThisBattle = false;
var lastVerdict = null;
function resetIdentityProbeForNewBattle() {
  probedThisBattle = false;
  lastVerdict = null;
}

// smoke_9a_stubs/web_data.mjs
async function loadPetCatalog() {
  return [];
}
async function loadSkillCatalog() {
  return [];
}

// src/lib/protocolTruthFeed.ts
init_seedDataSource();

// src/lib/effectNames.generated.ts
var EFFECT_NAMES = /* @__PURE__ */ new Map([
  [200074, { name: "\u504F\u632F", bases: [] }],
  [200075, { name: "\u76EE\u7A7A", bases: [] }],
  [200076, { name: "\u6C27\u5FAA\u73AF", bases: [] }],
  [200077, { name: "\u52C7\u6562", bases: [] }],
  [200078, { name: "\u751F\u7269\u78B1", bases: [] }],
  [200080, { name: "\u517B\u5206\u91CD\u5438\u6536", bases: [] }],
  [200081, { name: "\u8BC8\u6B7B", bases: [] }],
  [200082, { name: "\u6728\u6876\u620F\u6CD5", bases: [] }],
  [200083, { name: "\u8150\u690D\u5FAA\u73AF", bases: [] }],
  [200084, { name: "\u8425\u517B\u6DB2\u6CE1", bases: [] }],
  [200085, { name: "\u7CFB\u7EDF\u53D1\u80B2", bases: [] }],
  [200086, { name: "\u86F0\u4F0F", bases: [] }],
  [200087, { name: "\u751F\u957F", bases: [] }],
  [200088, { name: "\u633A\u8D77\u80F8\u812F", bases: [] }],
  [200089, { name: "\u78B0\u74F7", bases: [] }],
  [200090, { name: "\u58EE\u80C6", bases: [] }],
  [200091, { name: "\u56E4\u79EF", bases: [] }],
  [200092, { name: "\u8B66\u60D5", bases: [] }],
  [200093, { name: "\u8D77\u98DE\u52A0\u901F", bases: [] }],
  [200094, { name: "\u4FDD\u5B88\u6D3E", bases: [] }],
  [200095, { name: "\u53CC\u5411\u5149\u901F", bases: [] }],
  [200096, { name: "\u9F13\u6C14", bases: [] }],
  [200098, { name: "\u5171\u9E23", bases: [] }],
  [200099, { name: "\u4E0D\u79FB", bases: [] }],
  [200100, { name: "\u77F3\u5934\u5927\u9910", bases: [] }],
  [200102, { name: "\u5730\u8109", bases: [] }],
  [200103, { name: "\u523A\u80A4", bases: [] }],
  [200104, { name: "\u77F3\u5929\u5E73", bases: [] }],
  [200105, { name: "\u5954\u6CE2\u547D", bases: [] }],
  [200106, { name: "\u89C2\u661F", bases: [] }],
  [200107, { name: "\u6D78\u6DA6", bases: [] }],
  [200108, { name: "\u7F29\u58F3", bases: [] }],
  [200109, { name: "\u5B88\u62A4\u8005", bases: [] }],
  [200110, { name: "\u6C34\u7FFC\u63A8\u8FDB", bases: [] }],
  [200111, { name: "\u6EB6\u89E3\u6269\u6563", bases: [] }],
  [200112, { name: "\u503E\u8F67", bases: [] }],
  [200113, { name: "\u5BF9\u6D41", bases: [] }],
  [200114, { name: "\u6D04\u6E38", bases: [] }],
  [200115, { name: "\u6269\u6563\u4FB5\u8680", bases: [] }],
  [200116, { name: "\u6349\u8FF7\u85CF", bases: [] }],
  [200117, { name: "\u51B0\u94BB", bases: [] }],
  [200118, { name: "\u7ED3\u6676\u6C34", bases: [] }],
  [200120, { name: "\u51BB\u571F", bases: [] }],
  [200122, { name: "\u52A0\u4E2A\u96EA\u7403", bases: [] }],
  [200123, { name: "\u51B0\u5C01", bases: [] }],
  [200124, { name: "\u987A\u98CE", bases: [] }],
  [200125, { name: "\u5494\u5494\u51B2\u523A", bases: [] }],
  [200126, { name: "\u6D01\u7656", bases: [] }],
  [200127, { name: "\u5C55\u7FC5", bases: [] }],
  [200128, { name: "\u4E58\u98CE\u8FDE\u51FB", bases: [] }],
  [200129, { name: "\u5FEB\u9524", bases: [] }],
  [200130, { name: "\u5F02\u7C7B", bases: [] }],
  [200131, { name: "\u6BD2\u817A", bases: [] }],
  [200132, { name: "\u866B\u7FA4\u9F13\u821E", bases: [] }],
  [200133, { name: "\u632F\u594B\u866B\u5FC3", bases: [] }],
  [200136, { name: "\u82B1\u7CBE\u7075", bases: [] }],
  [200137, { name: "\u5951\u7EA6\u7684\u5F62\u72B6", bases: [] }],
  [200138, { name: "\u575A\u97E7\u94E0\u7532", bases: [] }],
  [200139, { name: "\u6E34\u6C42", bases: [] }],
  [200140, { name: "\u60B2\u60AF", bases: [] }],
  [200141, { name: "\u4ED8\u7ED9\u6076\u9B54\u7684\u8D4E\u4EF7", bases: [] }],
  [200142, { name: "\u77B3\u4E2D\u5012\u5F71", bases: [] }],
  [200143, { name: "\u5AC1\u7978", bases: [] }],
  [200144, { name: "\u6EF4\u773C\u6DB2", bases: [] }],
  [200146, { name: "\u52A9\u71C3", bases: [] }],
  [200147, { name: "\u6563\u70ED", bases: [] }],
  [200148, { name: "\u6597\u6280", bases: [] }],
  [200149, { name: "\u4E13\u6CE8\u529B", bases: [] }],
  [200150, { name: "\u7075\u9B42\u707C\u4F24", bases: [] }],
  [200151, { name: "\u4E0D\u6B7B\u9E1F", bases: [] }],
  [200152, { name: "\u4EC1\u5FC3", bases: [] }],
  [200153, { name: "\u84B8\u6C7D\u81A8\u80C0", bases: [] }],
  [200154, { name: "\u71C3\u70E7\u6548\u7387\u53D8\u66F4", bases: [] }],
  [200155, { name: "\u5C0F\u5077\u5C0F\u6478", bases: [] }],
  [200156, { name: "\u4E0B\u9ED1\u624B", bases: [] }],
  [200157, { name: "\u60CA\u5413", bases: [] }],
  [200158, { name: "\u6BD2\u8611\u83C7", bases: [] }],
  [200160, { name: "\u641C\u522E", bases: [] }],
  [200161, { name: "\u505A\u5669\u68A6", bases: [] }],
  [200162, { name: "\u567C\u556A\uFF01", bases: [] }],
  [200163, { name: "\u5FEB\u5145", bases: [] }],
  [200164, { name: "\u7535\u6D41\u523A\u6FC0", bases: [] }],
  [200165, { name: "\u9632\u8FC7\u8F7D\u4FDD\u62A4", bases: [] }],
  [200166, { name: "\u661F\u5730\u5584\u826F", bases: [] }],
  [200167, { name: "\u751F\u7269\u7535", bases: [] }],
  [200169, { name: "\u84C4\u7535\u6C60", bases: [] }],
  [200170, { name: "\u76F2\u62E7", bases: [] }],
  [200171, { name: "\u8D2A\u5FC3\u7B97\u6CD5", bases: [] }],
  [200172, { name: "\u5B9A\u5411\u7CBE\u70BC", bases: [] }],
  [200173, { name: "\u66B4\u98DF", bases: [] }],
  [200174, { name: "\u5AC9\u5992", bases: [] }],
  [200177, { name: "\u6162\u70ED\u578B", bases: [] }],
  [200178, { name: "\u8EAB\u7ECF\u767E\u7EC3", bases: [] }],
  [200179, { name: "\u95F4\u6B47\u5F0F\u8BAD\u7EC3", bases: [] }],
  [200180, { name: "\u5A01\u6151", bases: [] }],
  [200181, { name: "\u62E8\u6D6A\u9F13", bases: [] }],
  [200182, { name: "\u65E0\u5FE7\u65E0\u8651", bases: [] }],
  [200183, { name: "\u81EA\u7531\u98D8", bases: [] }],
  [200185, { name: "\u6BD2\u7259", bases: [] }],
  [200186, { name: "\u590D\u65B9\u6C64\u5242", bases: [] }],
  [200187, { name: "\u8680\u523B", bases: [] }],
  [200188, { name: "\u76F2\u4ECE", bases: [] }],
  [200189, { name: "\u5438\u79EF\u76D8", bases: [] }],
  [200191, { name: "\u6700\u597D\u7684\u4F19\u4F34", bases: [] }],
  [200192, { name: "\u7ED2\u7C89\u661F\u5149", bases: [] }],
  [200193, { name: "\u6708\u5149\u5BA1\u5224", bases: [] }],
  [200195, { name: "\u5316\u8327", bases: [] }],
  [200197, { name: "\u673A\u68B0\u53D8\u5F0F", bases: [] }],
  [200200, { name: "\u9A6C\u6B65", bases: [] }],
  [200201, { name: "\u64D2\u62FF", bases: [] }],
  [200202, { name: "\u8336\u591A\u915A", bases: [] }],
  [200203, { name: "\u7164\u6E23\u8349", bases: [] }],
  [200204, { name: "\u4FB5\u8680", bases: [] }],
  [200205, { name: "\u6708\u7259\u96EA\u7CD5", bases: [] }],
  [200208, { name: "\u6B63\u4F4D\u5B9D\u5251", bases: [] }],
  [200209, { name: "\u65E0\u5DEE\u522B\u8FC7\u6EE4", bases: [] }],
  [200210, { name: "\u5B88\u671B\u661F", bases: [] }],
  [200211, { name: "\u98D3\u98CE", bases: [] }],
  [200212, { name: "\u6E17\u900F", bases: [] }],
  [200213, { name: "\u5F97\u5BF8\u8FDB\u5C3A", bases: [] }],
  [200214, { name: "\u8D85\u805A\u80FD", bases: [] }],
  [200215, { name: "\u591A\u4EBA\u5BBF\u820D", bases: [] }],
  [200216, { name: "\u73CA\u745A\u9AA8", bases: [] }],
  [200217, { name: "\u4E0E\u661F\u661F\u540C\u884C", bases: [] }],
  [200218, { name: "\u6307\u6325\u5BB6", bases: [] }],
  [200219, { name: "\u8FDE\u7EED\u8D1F\u8377", bases: [] }],
  [200220, { name: "\u7A00\u517D\u82B1\u5B9D", bases: [] }],
  [200221, { name: "\u8861\u91CF", bases: [] }],
  [200222, { name: "\u9884\u8B66", bases: [] }],
  [200223, { name: "\u94C3\u5170\u665A\u949F", bases: [] }],
  [200224, { name: "\u6D88\u6CE2\u5757", bases: [] }],
  [200225, { name: "\u541F\u6E38\u4E4B\u5F26", bases: [] }],
  [200227, { name: "\u6CDB\u97F3\u5217", bases: [] }],
  [200228, { name: "\u5411\u5FC3\u529B", bases: [] }],
  [200229, { name: "\u56DB\u8F74\u673A\u5E8A", bases: [] }],
  [200230, { name: "\u4E0D\u673D", bases: [] }],
  [200231, { name: "\u5B64\u50B2", bases: [] }],
  [200232, { name: "\u9010\u9B42\u9E1F", bases: [] }],
  [200234, { name: "\u7FFC\u8F74", bases: [] }],
  [200235, { name: "\u865A\u5047\u5B9D\u7BB1", bases: [] }],
  [200236, { name: "\u817E\u632A", bases: [] }],
  [200237, { name: "\u4FDD\u536B", bases: [] }],
  [200238, { name: "\u597D\u8C61\u574F\u8C61", bases: [] }],
  [200239, { name: "\u624E\u624B", bases: [] }],
  [200240, { name: "\u8010\u6D3B\u738B", bases: [] }],
  [200241, { name: "\u9668\u843D", bases: [] }],
  [200242, { name: "\u7070\u8272\u8096\u50CF", bases: [] }],
  [200243, { name: "\u53D8\u5F62\u6D3B\u753B", bases: [] }],
  [200244, { name: "\u56FE\u4E66\u5B88\u536B\u8005", bases: [] }],
  [200245, { name: "\u6784\u88C5\u5951\u7EA6\u8005", bases: [] }],
  [200246, { name: "\u6574\u70B9\u62A5\u65F6", bases: [] }],
  [200247, { name: "\u5723\u706B\u9A91\u58EB", bases: [] }],
  [200248, { name: "\u601D\u7EF4\u4E4B\u76FE", bases: [] }],
  [200249, { name: "\u91CE\u6027\u611F\u5B98", bases: [] }],
  [200251, { name: "\u8840\u578B\u5438\u5F15", bases: [] }],
  [200252, { name: "\u7559\u5B66\u751F", bases: [] }],
  [200253, { name: "\u5409\u5229\u4E01\u7247", bases: [] }],
  [200254, { name: "\u7F8E\u62C9\u5FB7\u53CD\u5E94", bases: [] }],
  [200255, { name: "\u626B\u62D6\u4E00\u4F53", bases: [] }],
  [200256, { name: "\u7279\u6B8A\u6E05\u6D01\u573A\u666F", bases: [] }],
  [200257, { name: "\u6076\u9B54\u7684\u665A\u5BB4", bases: [] }],
  [200261, { name: "\u51B0\u6676\u53E4\u9F7F\u864E", bases: [] }],
  [200262, { name: "\u54E8\u5175", bases: [] }],
  [200264, { name: "\u957F\u4E45\u4FDD\u5B58\u5236\u6CD5", bases: [] }],
  [200267, { name: "\u6D82\u9E26", bases: [] }],
  [200268, { name: "\u7EDD\u5BF9\u79E9\u5E8F", bases: [] }],
  [200269, { name: "\u5F20\u5F1B\u6709\u5EA6", bases: [] }],
  [200272, { name: "\u9B54\u672F\u5E3D", bases: [] }],
  [200273, { name: "\u7130\u8272\u53CD\u5E94", bases: [] }],
  [200274, { name: "\u683C\u6597\u5C0F\u516B", bases: [] }],
  [200275, { name: "\u5408\u62CD", bases: [] }],
  [200276, { name: "\u5C0F\u5149", bases: [] }],
  [200278, { name: "\u8D85\u8D1F\u8377", bases: [] }],
  [200279, { name: "\u51A5\u53E4\u9F99", bases: [] }],
  [200281, { name: "\u817E\u632A", bases: [] }],
  [200282, { name: "\u4FDD\u536B", bases: [] }],
  [200283, { name: "\u597D\u8C61\u574F\u8C61", bases: [] }],
  [200285, { name: "\u5929\u901A\u5730\u660E", bases: [] }],
  [200286, { name: "\u72C2\u6B22\u5F00\u59CB", bases: [] }],
  [200287, { name: "\u6362\u789F", bases: [] }],
  [200288, { name: "\u62C9\u62C9\u961F\u957F", bases: [] }],
  [200289, { name: "\u620F\u800D", bases: [] }],
  [200290, { name: "\u5B89\u53EF", bases: [] }],
  [200291, { name: "\u5927\u96EA\u7403", bases: [] }],
  [200292, { name: "\u5927\u706B\u7403", bases: [] }],
  [200293, { name: "\u7206\u88C2\u7389\u7C73", bases: [] }],
  [200294, { name: "\u738B\u5B50\u7684\u8BFA\u8A00", bases: [] }],
  [200295, { name: "\u5B88\u671B\u8005", bases: [] }],
  [200296, { name: "\u8BC5\u5492", bases: [] }],
  [200297, { name: "\u83AB\u6BD4\u4E4C\u65AF", bases: [] }],
  [200298, { name: "\u6D41\u6C99\u7EDF\u6CBB\u8005", bases: [] }],
  [200299, { name: "\u76D8\u6839\u6728", bases: [] }],
  [200300, { name: "\u4E0A\u9501", bases: [] }],
  [200301, { name: "\u53CB\u8C0A\u4E4B\u679C", bases: [] }],
  [200302, { name: "\u6DEC\u70BC\u706B", bases: [] }],
  [200303, { name: "\u7535\u5B50\u97F3\u4E50", bases: [] }],
  [200304, { name: "\u8FCE\u5BBE", bases: [] }],
  [200305, { name: "\u4E00\u610F\u5B64\u884C", bases: [] }],
  [200306, { name: "\u6709\u6C42\u5FC5\u5E94", bases: [] }],
  [200307, { name: "\u732B\u7CBE\u7075\u7684\u793C\u7269", bases: [] }],
  [200308, { name: "\u5B89\u7720", bases: [] }],
  [200309, { name: "\u5B88\u62A4\u4E4B\u5FC3", bases: [] }],
  [200310, { name: "\u548C\u5F26\u5171\u632F", bases: [] }],
  [200311, { name: "\u51B0\u96EA\u9B42\u9B44", bases: [] }],
  [200312, { name: "\u5149\u5EA6\u6362\u7B97", bases: [] }],
  [200313, { name: "\u535A\u7269", bases: [] }],
  [280001, { name: "\u6D6A\u6F6E", bases: [] }],
  [280002, { name: "\u6DF1\u5C42\u6C27\u5FAA\u73AF", bases: [] }],
  [280003, { name: "\u7206\u71C3", bases: [] }],
  [280004, { name: "\u201C\u56FD\u738B\u201D\u7684\u5A01\u4E25", bases: [] }],
  [280005, { name: "\u6C34\u7FFC\u98DE\u5347", bases: [] }],
  [280006, { name: "\u866B\u7FA4\u7A81\u88AD", bases: [] }],
  [280007, { name: "\u5730\u8109\u9988\u8D60", bases: [] }],
  [280008, { name: "\u9AD8\u6D53\u751F\u7269\u78B1", bases: [] }],
  [280009, { name: "\u593A\u76EE", bases: [] }],
  [280010, { name: "\u5B8C\u5168\u504F\u632F", bases: [] }],
  [280011, { name: "\u5760\u661F", bases: [] }],
  [280012, { name: "\u6293\u5230\u4F60\u4E86", bases: [] }],
  [280013, { name: "\u517B\u5206\u5185\u5FAA\u73AF", bases: [] }],
  [280014, { name: "\u5168\u795E\u8D2F\u6CE8", bases: [] }],
  [280015, { name: "\u5927\u635E\u4E00\u7B14", bases: [] }],
  [280016, { name: "\u8D85\u7EA7\u7535\u6C60", bases: [] }],
  [280017, { name: "\u5B9D\u5251\u738B\u724C", bases: [] }],
  [280018, { name: "\u6E38\u5F0B", bases: [] }],
  [280019, { name: "\u5FA1\u9A7E\u4EB2\u5F81", bases: [] }],
  [280020, { name: "\u4E09\u9F13\u4F5C\u6C14", bases: [] }],
  [280021, { name: "\u5148\u77E5", bases: [] }],
  [280022, { name: "\u6EB6\u89E3\u8150\u8680", bases: [] }],
  [280023, { name: "\u7834\u7A7A", bases: [] }],
  [280024, { name: "\u60BC\u4EA1", bases: [] }],
  [280029, { name: "\u76F8\u4E89", bases: [] }],
  [280030, { name: "\u76DB\u5BB4", bases: [] }],
  [280031, { name: "\u8349\u6728\u82CF\u9192\u65F6", bases: [] }],
  [280032, { name: "\u8D2A\u5F97\u65E0\u538C", bases: [] }],
  [280033, { name: "\u567C\u556A\u567C\u556A\uFF01", bases: [] }],
  [280034, { name: "\u9F50\u9E23", bases: [] }],
  [280035, { name: "\u5F3A\u5236\u8FC7\u6EE4", bases: [] }],
  [280036, { name: "\u626B\u8361", bases: [] }],
  [299002, { name: "\uFF1F\uFF1F\uFF1F", bases: [] }],
  [20010010, { name: "\u7269\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001001] }],
  [20010011, { name: "\u6700\u597D\u7684\u4F19\u4F34", bases: [2001001, 2001001, 2001002, 2001002, 2001005, 2001005, 2001006, 2001006, 2001098, 2001098] }],
  [20010012, { name: "\u6E17\u900F", bases: [2001092, 2001093, 2001094, 2001095] }],
  [20010013, { name: "\u7269\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001001] }],
  [20010014, { name: "\u4E13\u6CE8\u529B", bases: [2001001] }],
  [20010015, { name: "\u5168\u795E\u8D2F\u6CE8", bases: [2001001] }],
  [20010016, { name: "\u866B\u7FA4\u9F13\u821E", bases: [2001001, 2001002, 2001005, 2001006, 2001098] }],
  [20010017, { name: "\u7269\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001001] }],
  [20010018, { name: "\u60B2\u60AF", bases: [2001001, 2001002] }],
  [20010019, { name: "\u7A7A\u7075\u6597\u58EB", bases: [2001001, 2001001, 2001001, 2001001, 2001001, 2001001, 2001001, 2001001, 2001001, 2001001, 2001002, 2001002, 2001002, 2001002, 2001001, 2001002, 2001002, 2001002, 2001002, 2001002, 2001002] }],
  [20010020, { name: "\u9B54\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001002] }],
  [20010021, { name: "\u5927\u96FE", bases: [2001002, 2001003] }],
  [20010022, { name: "\u9B54\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001002] }],
  [20010023, { name: "\u8425\u517B\u4F9B\u7ED9", bases: [2001001, 2001002] }],
  [20010024, { name: "\u9B54\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001002] }],
  [20010025, { name: "\u6210\u957F", bases: [2001092, 2001093, 2001094, 2001095] }],
  [20010026, { name: "\u5C5E\u6027\u63D0\u5347", bases: [2001129, 2001130, 2001131, 2001132, 2001133] }],
  [20010027, { name: "\u5C5E\u6027\u63D0\u5347", bases: [2001134, 2001135, 2001136, 2001137, 2001138] }],
  [20010028, { name: "\u5C5E\u6027\u63D0\u5347", bases: [2001139, 2001140, 2001141, 2001142, 2001143] }],
  [20010029, { name: "\u653B\u9632\u63D0\u5347", bases: [2001134, 2001135, 2001136, 2001137] }],
  [20010030, { name: "\u7269\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001003] }],
  [20010031, { name: "\u7269\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001003] }],
  [20010032, { name: "\u548C\u5E73\u4E3B\u4E49", bases: [2001003, 2001004, 2001003, 2001004, 2001003, 2001004, 2001003, 2001004, 2001003, 2001004, 2032902] }],
  [20010033, { name: "\u7269\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001003] }],
  [20010034, { name: "\u89C4\u5219-\u653B\u51FB\u63D0\u534730%", bases: [2001134, 2001135] }],
  [20010035, { name: "\u89C4\u5219-\u653B\u51FB\u964D\u4F4E10%", bases: [2001151] }],
  [20010036, { name: "\u5267\u60C5--\u53CC\u4EBA\u8001\u5E08buff", bases: [2001054, 2001055, 2003038] }],
  [20010037, { name: "\u7269\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001003, 2001003, 2001003, 2001003, 2001003] }],
  [20010040, { name: "\u9B54\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001004] }],
  [20010041, { name: "\u9B54\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001004] }],
  [20010042, { name: "\u9B54\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001004] }],
  [20010043, { name: "\u9B54\u653B\u7B49\u7EA7\u964D\u4F4E", bases: [2001004, 2001004, 2001004, 2001004, 2001004] }],
  [20010050, { name: "\u7269\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001005] }],
  [20010051, { name: "\u7269\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001005] }],
  [20010052, { name: "\u4FDD\u5B88\u6D3E", bases: [2001005, 2001005, 2001005, 2001005, 2001005, 2001006, 2001006, 2001006, 2001006, 2001006, 2001005, 2001005, 2001005, 2001006, 2001006, 2001006] }],
  [20010053, { name: "\u6E38\u5F0B", bases: [2001005, 2001005, 2001005, 2001006, 2001006, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20010054, { name: "\u56E4\u79EF", bases: [2001005, 2001006] }],
  [20010055, { name: "\u7269\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001005] }],
  [20010056, { name: "\u6148\u6BCD\u9F20", bases: [2001005, 2001009] }],
  [20010057, { name: "\u7269\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001005] }],
  [20010058, { name: "\u9632\u5FA1\u7B49\u7EA7\u63D0\u5347", bases: [2001005, 2001006] }],
  [20010060, { name: "\u9B54\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001006] }],
  [20010061, { name: "\u9B54\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001006] }],
  [20010062, { name: "\u9B54\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001006] }],
  [20010070, { name: "\u7269\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001007] }],
  [20010071, { name: "\u7269\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001007] }],
  [20010072, { name: "\u7269\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001007] }],
  [20010073, { name: "\u901A\u7528\u7269\u9632\u7B49\u524A\u51CFdebuff10%", bases: [2001007] }],
  [20010080, { name: "\u9B54\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001008] }],
  [20010081, { name: "\u9B54\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001008] }],
  [20010082, { name: "\u9B54\u9632\u7B49\u7EA7\u964D\u4F4E", bases: [2001008] }],
  [20010083, { name: "\u901A\u7528\u9B54\u9632\u7B49\u524A\u51CFdebuff10%", bases: [2001008] }],
  [20010090, { name: "\u51CF\u901F\u5370\u8BB0", bases: [2001009] }],
  [20010091, { name: "\u901F\u5EA6\u964D\u4F4E", bases: [2001009] }],
  [20010092, { name: "\u51CF\u901F\u5370\u8BB0", bases: [2001009] }],
  [20010093, { name: "\u901F\u5EA6\u964D\u4F4E", bases: [2001009] }],
  [20010100, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001010] }],
  [20010101, { name: "\u52A0\u901F\u5370\u8BB0", bases: [2001010] }],
  [20010102, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001010] }],
  [20010103, { name: "\u4E58\u98CE", bases: [2001010] }],
  [20010104, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001010] }],
  [20010105, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001010] }],
  [20010110, { name: "\u4EB2\u548C\u3010\u5F31\u3011", bases: [2001011] }],
  [20010130, { name: "\u4EB2\u548C\u3010\u5F3A\u3011", bases: [2001013] }],
  [20010150, { name: "\u62B5\u89E6\u3010\u5F31\u3011", bases: [2001015] }],
  [20010170, { name: "\u62B5\u89E6\u3010\u5F3A\u3011", bases: [2001017] }],
  [20010190, { name: "\u7834\u7EFD", bases: [2001019] }],
  [20010200, { name: "\u51FB\u7834\u5F31\u70B9", bases: [2001083, 2001084] }],
  [20010210, { name: "\u52A0\u901F", bases: [2001021] }],
  [20010220, { name: "\u76FE\u724C\u6ED1\u677F", bases: [2001022] }],
  [20010230, { name: "\u805A\u9B54", bases: [2001023] }],
  [20010240, { name: "\u666E\u901A\u7CFB\u53CB\u5584", bases: [2001024] }],
  [20010250, { name: "\u706B\u7CFB\u53CB\u5584", bases: [2001025] }],
  [20010260, { name: "\u6BD2\u7CFB\u53CB\u5584", bases: [2001026] }],
  [20010270, { name: "\u4E0E\u529B", bases: [2001027, 2001028] }],
  [20010280, { name: "\u653B\u51FB\u63D0\u5347", bases: [2001001, 2001002] }],
  [20010281, { name: "\u653B\u51FB\u63D0\u5347", bases: [2001001, 2001002] }],
  [20010282, { name: "\u6124\u6012", bases: [2001001, 2001002, 2001001, 2001002] }],
  [20010290, { name: "\u98DF\u68A6", bases: [2001029] }],
  [20010300, { name: "\u672A\u6765\u53EF\u671F-\u8BA1\u6570", bases: [2001030] }],
  [20010310, { name: "\u6B66\u7CFB\u53CB\u5584", bases: [2001031] }],
  [20010320, { name: "\u653B\u51FB\u7B49\u7EA7\u63D0\u5347", bases: [2001032] }],
  [20010330, { name: "\u901F\u5EA6\u7B49\u7EA7\u63D0\u5347", bases: [2001033] }],
  [20010340, { name: "\u78D0\u77F3", bases: [2001034] }],
  [20010350, { name: "\u5730\u7CFB\u53CB\u5584-\u5C42\u6570", bases: [2001035] }],
  [20010360, { name: "\u4E89\u96C4", bases: [2001036] }],
  [20010370, { name: "\u9752\u8349\u62B1\u6795", bases: [2001037] }],
  [20010380, { name: "\u8702\u9E23", bases: [2001038] }],
  [20010390, { name: "\u7075\u529B\u53F7\u89D2", bases: [2001039] }],
  [20010400, { name: "\u66B4\u51FB\u7387\u589E\u52A0\uFF08\u5267\u60C5\uFF09", bases: [2001040] }],
  [20010410, { name: "\u72EE\u543C", bases: [2001041, 2001042] }],
  [20010420, { name: "\u7269\u653B\u7B49\u7EA7\u63D0\u5347", bases: [2001001] }],
  [20010430, { name: "\u7FFC\u7CFB\u53CB\u5584", bases: [2001043] }],
  [20010440, { name: "\u5267\u60C5\u7528\u9ED1\u96FE", bases: [2001079] }],
  [20010441, { name: "\u9ED1\u9B54\u6CD5\u53D8\u8EAB", bases: [2001079] }],
  [20010580, { name: "\u7269\u9632\u7B49\u7EA7\u63D0\u5347", bases: [2001058] }],
  [20010581, { name: "\u653B\u51FB\u7B49\u7EA7\u63D0\u5347", bases: [2001056] }],
  [20010582, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001128] }],
  [20010600, { name: "\u5C5E\u6027\u5F3A\u5316", bases: [2001060, 2001061, 2001062, 2001063, 2001064] }],
  [20010650, { name: "\u5C5E\u6027\u5F3A\u5316", bases: [2001065, 2001066, 2001067, 2001068, 2001069] }],
  [20010700, { name: "\u9ED1\u9B54\u6CD5", bases: [2001070, 2001071, 2001072, 2001073, 2001085] }],
  [20010701, { name: "\u9ED1\u9B54\u6CD5", bases: [2011101] }],
  [20010702, { name: "\u9ED1\u9B54\u6CD5\u8BC5\u5492", bases: [2007003] }],
  [20010703, { name: "\u9ED1\u9B54\u6CD5\u8BC5\u5492", bases: [2001008, 2001007] }],
  [20010704, { name: "\u9ED1\u9B54\u6CD5\u8BC5\u5492", bases: [2001009] }],
  [20010705, { name: "\u9ED1\u9B54\u6CD5\u751F\u547D\u5438\u6536", bases: [2071003] }],
  [20010706, { name: "\u9ED1\u9B54\u6CD5\u5F3A\u5316", bases: [2001001, 2001002, 2001005, 2001006, 2001010] }],
  [20010740, { name: "\u9ED1\u9B54\u6CD5\uFF08\u5F31\uFF09", bases: [2001074, 2001075, 2001076, 2001077, 2001086] }],
  [20010741, { name: "\u9ED1\u9B54\u6CD5", bases: [2001074, 2001075, 2001076, 2001077] }],
  [20010742, { name: "\u9ED1\u9B54\u6CD5", bases: [2001074, 2001075, 2001076, 2001077, 2001069, 2003005] }],
  [20010745, { name: "\u5931\u53BB\u540D\u5B57", bases: [] }],
  [20010746, { name: "\u5669\u68A6\u5E38\u9A7B\u7684\u62A4\u76FE", bases: [2011039] }],
  [20010747, { name: "\u5669\u68A6\u62A4\u76FE\u7684\u95EA\u70C1\u6548\u679C", bases: [2001097] }],
  [20010748, { name: "\u4F24\u5BB3\u56FA\u5B9A\u5316(\u73A9\u5BB6)", bases: [2122001] }],
  [20010749, { name: "\u6839\u636E\u540D\u5B57\u957F\u5EA6\u83B7\u5F97\u4F24\u5BB3\u5F3A\u5316", bases: [2123001] }],
  [20010750, { name: "\u4F24\u5BB3\u56FA\u5B9A\u5316(boss)", bases: [2122002] }],
  [20010780, { name: "\u9ED1\u6D1E", bases: [2001078] }],
  [20010790, { name: "\u840C\u5316\u6807\u8BB0", bases: [2001079] }],
  [20010791, { name: "\u840C\u5316", bases: [2001079] }],
  [20010792, { name: "\u7814\u78E8", bases: [2001079] }],
  [20010793, { name: "\u52A0\u6C34", bases: [2001079] }],
  [20010794, { name: "\u901A\u7528AI--\u4E0A\u56DE\u5408\u5E94\u5BF9\u6210\u529F\u6807\u8BB0", bases: [2001079] }],
  [20010795, { name: "\u901A\u7528AI--\u5165\u573A\u6B21\u6570\u6807\u8BB0", bases: [2001079] }],
  [20010800, { name: "\u514D\u75AB\u84C4\u529B\u6807\u8BB0", bases: [2001080] }],
  [20010810, { name: "\u96EA\u9690\u5A03\u5A03\u6807\u8BB0", bases: [2001081] }],
  [20010811, { name: "\u9ED1\u9B54\u6CD5\u81EA\u6740\u6807\u8BB0", bases: [2001081] }],
  [20010812, { name: "\u98DF\u5C18\u77ED\u7ED2\u6807\u8BB0", bases: [2001081] }],
  [20010813, { name: "\u7FE0\u9876\u592B\u4EBA\u6807\u8BB0", bases: [2001081] }],
  [20010814, { name: "\u5207\u5149\u868A\u6807\u8BB0", bases: [2001081] }],
  [20010815, { name: "\u517B\u5206\u6C72\u53D6\u6807\u8BB0", bases: [2001081] }],
  [20010816, { name: "\u666E\u901A\u6807\u8BB0", bases: [2001081] }],
  [20010817, { name: "\u8349\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010818, { name: "\u6C34\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010819, { name: "\u706B\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010820, { name: "\u5149\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010821, { name: "\u673A\u68B0\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010822, { name: "\u5730\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010823, { name: "\u9F99\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010824, { name: "\u51B0\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010825, { name: "\u7535\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010826, { name: "\u866B\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010827, { name: "\u7FFC\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010828, { name: "\u6B66\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010829, { name: "\u6BD2\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010830, { name: "\u840C\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010831, { name: "\u5E7D\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010832, { name: "\u6076\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010833, { name: "\u5E7B\u7CFB\u6807\u8BB0", bases: [2001081] }],
  [20010834, { name: "\u9996\u9886dot\u6807\u8BB0", bases: [2001081] }],
  [20010835, { name: "\u871C\u679C\u7075\u6807\u8BB0", bases: [2001081] }],
  [20010836, { name: "\u534A\u673D\u871C\u679C\u7075", bases: [2001081] }],
  [20010837, { name: "\u541F\u6E38\u4E4B\u5F26", bases: [2001081] }],
  [20010840, { name: "\u9996\u9886\u6218\u5439\u98DE", bases: [2001082] }],
  [20010850, { name: "\u72C2\u66B4\u6807\u8BB01--\u521D\u7EA7\u5669\u68A6", bases: [2001081] }],
  [20010851, { name: "\u72C2\u66B4\u6807\u8BB02--\u4E2D\u7EA7\u5669\u68A6", bases: [2001081] }],
  [20010852, { name: "\u72C2\u66B4\u6807\u8BB03--\u9AD8\u7EA7\u5669\u68A6", bases: [2001081] }],
  [20010853, { name: "\u7389\u77F3\u4FF1\u711A\u8BA1\u65F6\u6807\u8BB0", bases: [2001081] }],
  [20010854, { name: "\u9996\u9886\u8840\u8109\u6807\u8BB0", bases: [2001081] }],
  [20010855, { name: "\u975E\u7CFB\u522B\u8840\u8109\u6807\u8BB0", bases: [2001081] }],
  [20010856, { name: "\u5669\u68A6\u8840\u8109\u6807\u8BB0", bases: [2001081] }],
  [20011010, { name: "\u84C4\u7535\u6C60", bases: [2001001, 2001002, 2001001, 2001002] }],
  [20011011, { name: "\u653B\u51FB\u7B49\u7EA7\u63D0\u5347", bases: [2001001, 2001002] }],
  [20011012, { name: "eff49\u8868\u6F14\u7528buff", bases: [2001078] }],
  [20011013, { name: "\u866B\u7FA4\u7A81\u88AD", bases: [2001087, 2001088, 2001089, 2001090, 2001091] }],
  [20011200, { name: "\u7269\u653B\u7FFB\u500D", bases: [2001120] }],
  [20011210, { name: "\u9B54\u653B\u7FFB\u500D", bases: [2001121] }],
  [20011220, { name: "\u7269\u9632\u7FFB\u500D", bases: [2001122] }],
  [20011230, { name: "\u9B54\u9632\u7FFB\u500D", bases: [2001123] }],
  [20011240, { name: "\u901F\u5EA6\u7FFB\u500D", bases: [2001124] }],
  [20011250, { name: "\u8D85\u7EA7\u7535\u6C60", bases: [2001001, 2001002, 2001001, 2001002, 2001001, 2001002] }],
  [20011290, { name: "\u7269\u653B\u63D0\u5347", bases: [2001129] }],
  [20011300, { name: "\u9B54\u653B\u63D0\u5347", bases: [2001130] }],
  [20011310, { name: "\u7269\u9632\u63D0\u5347", bases: [2001131] }],
  [20011320, { name: "\u9B54\u9632\u63D0\u5347", bases: [2001132] }],
  [20011330, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001133] }],
  [20011340, { name: "\u7269\u653B\u63D0\u5347", bases: [2001134] }],
  [20011350, { name: "\u9B54\u653B\u63D0\u5347", bases: [2001135] }],
  [20011360, { name: "\u7269\u9632\u63D0\u5347", bases: [2001136] }],
  [20011370, { name: "\u9B54\u9632\u63D0\u5347", bases: [2001137] }],
  [20011380, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001138] }],
  [20011390, { name: "\u7269\u653B\u63D0\u5347", bases: [2001139] }],
  [20011400, { name: "\u9B54\u653B\u63D0\u5347", bases: [2001140] }],
  [20011410, { name: "\u7269\u9632\u63D0\u5347", bases: [2001141] }],
  [20011420, { name: "\u9B54\u9632\u63D0\u5347", bases: [2001142] }],
  [20011430, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001143] }],
  [20011440, { name: "\u9632\u5FA1\u964D\u4F4E", bases: [2001144, 2001145] }],
  [20011460, { name: "\u901F\u5EA6\u63D0\u5347", bases: [2001146] }],
  [20011470, { name: "\u7269\u653B\u63D0\u5347", bases: [2001147] }],
  [20011480, { name: "\u9B54\u653B\u63D0\u5347", bases: [2001148] }],
  [20011490, { name: "\u7269\u9632\u63D0\u5347", bases: [2001149] }],
  [20011500, { name: "\u9B54\u9632\u63D0\u5347", bases: [2001150] }],
  [20011510, { name: "\u5168\u5C5E\u6027\u5F3A\u5316\uFF08\u9690\u85CF\uFF09", bases: [2001134, 2001135, 2001136, 2001132, 2001138] }],
  [20011511, { name: "\u9650\u5236\u89E3\u9664", bases: [2001134, 2001135, 2001136, 2001132, 2001138] }],
  [20011521, { name: "\u52A9\u71C3", bases: [2001001, 2001002] }],
  [20011522, { name: "\u7206\u71C3", bases: [2001001, 2001002] }],
  [20011523, { name: "\u6307\u6325\u5BB6", bases: [2001001, 2001001, 2001002, 2001002] }],
  [20011524, { name: "\u641C\u522E", bases: [2001002, 2001002] }],
  [20011525, { name: "\u95F4\u6B47\u5F0F\u8BAD\u7EC3", bases: [2001001, 2001001, 2001009] }],
  [20011526, { name: "\u9F13\u6C14", bases: [2001001, 2001002, 2001005, 2001006, 2001001, 2001002, 2001005, 2001006] }],
  [20011527, { name: "\u4E09\u9F13\u4F5C\u6C14", bases: [2001001, 2001002, 2001005, 2001006, 2001001, 2001002, 2001005, 2001006] }],
  [20011528, { name: "\u6076\u9B54\u7684\u665A\u5BB4", bases: [2001001, 2001002] }],
  [20011529, { name: "\u9884\u8B66", bases: [2001010, 2001010, 2001010, 2001010, 2001010] }],
  [20011530, { name: "\u5148\u77E5", bases: [2001010, 2001010, 2001010, 2001010, 2001010, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002] }],
  [20011531, { name: "\u56FE\u4E66\u5B88\u536B\u8005", bases: [2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002] }],
  [20011532, { name: "\u6784\u88C5\u5951\u7EA6\u8005", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011533, { name: "\u54E8\u5175", bases: [2001010, 2001010, 2001010, 2001010, 2001010] }],
  [20011534, { name: "\u56E4\u79EF", bases: [2001005, 2001006, 2001005, 2001006] }],
  [20011535, { name: "\u56E4\u79EF", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011536, { name: "\u56E4\u79EF", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011537, { name: "\u56E4\u79EF", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011538, { name: "\u56E4\u79EF", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011539, { name: "\u5F20\u5F1B\u6709\u5EA6", bases: [2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002] }],
  [20011540, { name: "\u5F20\u5F1B\u6709\u5EA6", bases: [2001005, 2001006, 2001005, 2001006, 2001005, 2001006, 2001005, 2001006] }],
  [20011541, { name: "\u60B2\u60AF", bases: [2001001, 2001002] }],
  [20011542, { name: "\u60BC\u4EA1", bases: [2001001, 2001002] }],
  [20011543, { name: "\u4FDD\u536B", bases: [2001081] }],
  [20011544, { name: "\u817E\u632A", bases: [2001081] }],
  [20011545, { name: "\u597D\u8C61\u574F\u8C61", bases: [2001081] }],
  [20011546, { name: "\u4FDD\u536B", bases: [2001081] }],
  [20011547, { name: "\u817E\u632A", bases: [2001081] }],
  [20011548, { name: "\u597D\u8C61\u574F\u8C61", bases: [2001081] }],
  [20011549, { name: "\u505A\u5669\u68A6", bases: [2001081] }],
  [20011550, { name: "\u5168\u5C5E\u6027", bases: [2001001, 2001002, 2001005, 2001006, 2001098] }],
  [20011551, { name: "\u5951\u7EA6\u7684\u5F62\u72B6", bases: [2001158, 2001159, 2001162, 2001163, 2001166] }],
  [20011552, { name: "\u5951\u7EA6\u7684\u5F62\u72B6", bases: [2001158, 2001159, 2001162, 2001163, 2001166, 2001158, 2001159, 2001162, 2001163, 2001166] }],
  [20011553, { name: "\u5951\u7EA6\u7684\u5F62\u72B6", bases: [2001158, 2001159, 2001162, 2001163, 2001166, 2001158, 2001159, 2001162, 2001163, 2001166, 2001158, 2001159, 2001162, 2001163, 2001166] }],
  [20011554, { name: "\u5168\u5C5E\u6027", bases: [2001001, 2001002, 2001005, 2001006, 2001098] }],
  [20011560, { name: "\u6E17\u900F", bases: [2001092, 2001093, 2001094, 2001095] }],
  [20011570, { name: "\u4E0D\u542C\u8BDD", bases: [2001081] }],
  [20011571, { name: "\u4E0D\u542C\u8BDD", bases: [2001081] }],
  [20011572, { name: "\u4E0D\u542C\u8BDD", bases: [2001081] }],
  [20011573, { name: "\u4E0D\u542C\u8BDD", bases: [2001081] }],
  [20011574, { name: "\u4E0D\u80FD\u840C\u5316\u6807\u8BB0", bases: [2001081] }],
  [20011575, { name: "\u80FD\u840C\u5316\u6807\u8BB0", bases: [2001081] }],
  [20011576, { name: "\u6708\u7259\u96EA\u718A\u98D8\u5B57\u7528\u6807\u8BB0", bases: [2001081] }],
  [20011577, { name: "\u6708\u7259\u96EA\u7CD5", bases: [2001081] }],
  [20011578, { name: "\u711A\u70E7\u70D9\u5370\u6807\u8BB0", bases: [2001081] }],
  [20030010, { name: "\u514D\u75AB", bases: [2003004, 2003006] }],
  [20030011, { name: "\u514D\u75AB", bases: [2003001, 2003002, 2003003, 2003004, 2003006, 2003007, 2003026, 2003027] }],
  [20030012, { name: "\u73A9\u5BB6\u514D\u75AB", bases: [2003015] }],
  [20030013, { name: "boss\u514D\u75AB", bases: [2003015, 2003035] }],
  [20030014, { name: "\u514D\u75AB", bases: [2003008] }],
  [20030020, { name: "\u514D\u75AB", bases: [2003001] }],
  [20030030, { name: "\u514D\u75AB", bases: [2003002] }],
  [20030031, { name: "\u514D\u75AB", bases: [2003002] }],
  [20030040, { name: "\u514D\u75AB", bases: [2003003] }],
  [20030041, { name: "\u514D\u75AB", bases: [2003003] }],
  [20030050, { name: "\u514D\u75AB", bases: [2003007] }],
  [20030051, { name: "\u514D\u75AB", bases: [2003007] }],
  [20030052, { name: "\u89C4\u5219--\u514D\u75AB\u8D1F\u9762", bases: [2003005] }],
  [20030060, { name: "\u514D\u75AB\u4E2D\u6BD2\u548C\u707C\u70E7", bases: [2003001, 2003002] }],
  [20030070, { name: "\u514D\u75AB\u4E2D\u6BD2\u548C\u5BC4\u751F", bases: [2003001, 2003003] }],
  [20030080, { name: "\u514D\u75AB\u4E2D\u6BD2\u548C\u51BB\u7ED3", bases: [2003001, 2003007] }],
  [20030090, { name: "\u514D\u75AB\u5BC4\u751F\u548C\u707C\u70E7", bases: [2003003, 2003002] }],
  [20030100, { name: "\u514D\u75AB\u5BC4\u751F\u548C\u51BB\u7ED3", bases: [2003003, 2003007] }],
  [20030110, { name: "\u514D\u75AB\u51BB\u7ED3\u548C\u707C\u70E7", bases: [2003002, 2003007] }],
  [20030160, { name: "\u7535\u54A9\u54A9\u514D\u75AB", bases: [2003016] }],
  [20030170, { name: "\u514D\u75AB\u84C4\u529B", bases: [2003017] }],
  [20030180, { name: "\u514D\u75AB\u84C4\u529B", bases: [2003018] }],
  [20030190, { name: "\u514D\u75AB\u79FB\u9664\u840C\u5316", bases: [2003019] }],
  [20030200, { name: "\u514D\u75AB\u541E\u566C\u540D\u5B57", bases: [2003021] }],
  [20030201, { name: "\u514D\u75AB\u80FD\u91CF-10", bases: [2003022] }],
  [20030220, { name: "\u6EAF\u6E90\u949F\u514D\u75AB", bases: [2003024] }],
  [20030230, { name: "\u514D\u75AB\u83B7\u5F97\u840C\u5316", bases: [2003023] }],
  [20030250, { name: "\u89C4\u5219--\u514D\u75AB\u633A\u4F4F", bases: [2003025] }],
  [20030330, { name: "\u514D\u75AB\u79EF\u84C4", bases: [2003033] }],
  [20030340, { name: "\u514D\u75AB", bases: [2003003, 2003034] }],
  [20030350, { name: "\u514D\u75AB\u840C\u5316", bases: [2003035] }],
  [20030370, { name: "s2\u8D5B\u5B63\u5929\u8D4B---\u514D\u75AB\u7EDD\u5904\u9022\u751F", bases: [2003037] }],
  [20030390, { name: "\u514D\u75AB\u503E\u6CFB", bases: [2003039] }],
  [20040010, { name: "\u7981\u6B62\u66F4\u6362", bases: [2004001, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20040011, { name: "\u7981\u6B62\u66F4\u6362", bases: [2004001, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20040012, { name: "\u633D\u7559", bases: [2004001, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20040013, { name: "\u7981\u6B62\u66F4\u6362", bases: [2004001, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20040014, { name: "\u7981\u6B62\u66F4\u6362", bases: [2004001, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20040020, { name: "\u78D0\u77F3", bases: [2004002] }],
  [20040030, { name: "\u7729\u6655", bases: [2004003] }],
  [20040031, { name: "\u7729\u6655", bases: [2004003] }],
  [20040032, { name: "\u7729\u6655", bases: [2004003] }],
  [20040033, { name: "\u7729\u6655", bases: [2004003] }],
  [20040034, { name: "\u7729\u6655", bases: [2004003] }],
  [20040035, { name: "\u7729\u6655", bases: [2004003, 2017165] }],
  [20040036, { name: "\u7729\u6655", bases: [2004003, 2017165] }],
  [20040037, { name: "\u7729\u6655", bases: [2004003, 2017165] }],
  [20050010, { name: "\u5BC4\u751F", bases: [2005001] }],
  [20060010, { name: "\u6DF1\u5EA6\u7761\u7720", bases: [2006001] }],
  [20060020, { name: "\u7729\u6655", bases: [2006001] }],
  [20060021, { name: "\u7729\u6655", bases: [2006001, 2011013] }],
  [20060030, { name: "\u7729\u6655", bases: [2006001] }],
  [20060040, { name: "\u7729\u6655", bases: [2006003] }],
  [20060050, { name: "\u6280\u80FD\u5C01\u5370", bases: [2006004] }],
  [20060051, { name: "\u6280\u80FD\u5C01\u5370", bases: [2006005] }],
  [20060060, { name: "\u5C01\u7981\u805A\u80FD", bases: [2006006] }],
  [20060070, { name: "\u5C01\u5370\u805A\u80FD", bases: [2006007] }],
  [20060080, { name: "\u65E0\u6CD5\u4F7F\u7528\u72B6\u6001\u6280\u80FD", bases: [2006008] }],
  [20060090, { name: "\u6280\u80FD\u5C01\u7981", bases: [2006009] }],
  [20060100, { name: "\u5267\u60C5-\u7729\u6655\uFF08\u65E0\u63D0\u793A\uFF09", bases: [2006003] }],
  [20070010, { name: "\u4E2D\u6BD2", bases: [2007001] }],
  [20070011, { name: "\u4E2D\u6BD2\u5370\u8BB0", bases: [2007001] }],
  [20070012, { name: "\u4E2D\u6BD2\u5370\u8BB0", bases: [2007001] }],
  [20070020, { name: "\u707C\u70E7", bases: [2007002] }],
  [20070030, { name: "\u8BC5\u5492", bases: [2007004] }],
  [20070050, { name: "\u7389\u77F3\u4FF1\u711A", bases: [2007005] }],
  [20070060, { name: "\u7075\u9B42\u71C3\u70E7", bases: [2007006] }],
  [20070070, { name: "\u5267\u60C5--\u5E7B\u738B\u5FC5\u6740", bases: [2007007] }],
  [20090010, { name: "\u6D4B\u8BD59", bases: [2009001] }],
  [20100010, { name: "\u6728\u6876\u620F\u6CD5", bases: [2010001] }],
  [20100020, { name: "\u4E0B\u4E2A\u7CBE\u7075\u56DE\u8840", bases: [2010002] }],
  [20100030, { name: "\u4E0B\u4E2A\u7CBE\u7075\u56DE\u80FD\u91CF", bases: [2010003] }],
  [20100040, { name: "\u6697\u6D41", bases: [2010004] }],
  [20100050, { name: "\u8336\u591A\u915A", bases: [2010005] }],
  [20100060, { name: "\u7F8E\u62C9\u5FB7\u53CD\u5E94", bases: [2010006] }],
  [20100070, { name: "\u5409\u5229\u4E01\u7247", bases: [2010007] }],
  [20100080, { name: "\u4E0B\u4E2A\u7CBE\u7075\u7EE7\u627F\u589E\u76CA", bases: [2010008] }],
  [20100090, { name: "\u4E0B\u4E2A\u7CBE\u7075\u7EE7\u627F\u51CF\u76CA", bases: [2010009] }],
  [20100091, { name: "\u4E0B\u4E2A\u7CBE\u7075\u7EE7\u627F\u589E\u76CA\u51CF\u76CA", bases: [2010008, 2010009] }],
  [20110010, { name: "\u9632\u5FA1", bases: [2011001] }],
  [20110020, { name: "\u7EDD\u5BF9\u9632\u5FA1", bases: [2011002] }],
  [20110030, { name: "\u9632\u5FA1", bases: [2011003] }],
  [20110031, { name: "\u9632\u5FA1", bases: [2011003] }],
  [20110040, { name: "\u9632\u5FA1", bases: [2011004] }],
  [20110050, { name: "\u9632\u5FA1", bases: [2011005] }],
  [20110060, { name: "\u9632\u5FA1", bases: [2011006] }],
  [20110070, { name: "\u9632\u5FA1", bases: [2011007] }],
  [20110080, { name: "\u51B0\u76FE-\u51CF\u4F2480", bases: [2011008] }],
  [20110090, { name: "\u9996\u9886\u6C34\u6CE1\u76FE--\u51CF\u4F2450", bases: [2011009] }],
  [20110100, { name: "\u9632\u5FA1", bases: [2011010] }],
  [20110110, { name: "\u9632\u53CD", bases: [2011011] }],
  [20110120, { name: "60\u51CF\u4F24", bases: [2011012] }],
  [20110130, { name: "\u5927\u6CD5\u9635", bases: [2011013] }],
  [20110131, { name: "\u5669\u68A6--\u65E0\u654C1\u56DE\u5408", bases: [2011013] }],
  [20110140, { name: "\u5927\u6CD5\u9635", bases: [2011014] }],
  [20110150, { name: "\u751F\u673A\u52C3\u52C3", bases: [2011015] }],
  [20110160, { name: "50\u51CF\u4F24", bases: [2011016] }],
  [20110170, { name: "\u706B\u7130\u62A4\u76FE", bases: [2011017] }],
  [20110180, { name: "\u6C34\u9690", bases: [2011018] }],
  [20110190, { name: "70\u51CF\u4F24", bases: [2011019] }],
  [20110200, { name: "\u6C34\u73AF", bases: [2011020] }],
  [20110210, { name: "\u5D0E\u5C96\u5916\u58F3", bases: [2011021] }],
  [20110220, { name: "\u786C\u5316", bases: [2011022] }],
  [20110230, { name: "90\u51CF\u4F24", bases: [2011023] }],
  [20110240, { name: "\u9041\u5730", bases: [2011024] }],
  [20110250, { name: "\u7B49\u4EF7\u4EA4\u6362", bases: [2011025] }],
  [20110260, { name: "\u6076\u989C", bases: [2011026] }],
  [20110270, { name: "\u5947\u5E7B\u9677\u9631", bases: [2011027] }],
  [20110280, { name: "\u5E7B\u969C", bases: [2011028] }],
  [20110290, { name: "\u98CE\u5899", bases: [2011029] }],
  [20110300, { name: "\u51B0\u5316", bases: [2011030] }],
  [20110310, { name: "80\u51CF\u4F24", bases: [2011031] }],
  [20110320, { name: "\u632A\u79FB", bases: [2011032] }],
  [20110330, { name: "\u94A2\u5316", bases: [2011033] }],
  [20110340, { name: "\u5E7D\u7075\u8138", bases: [2011034] }],
  [20110350, { name: "\u51494", bases: [2011035] }],
  [20110360, { name: "\u753511", bases: [2011036] }],
  [20110370, { name: "\u5495\u561F\u5495\u561F\u5657", bases: [2011037] }],
  [20110371, { name: "\u89C4\u5219--\u6C34\u7CFB\u514D\u75AB", bases: [2011040] }],
  [20110380, { name: "\u63A9\u62A4", bases: [2011019] }],
  [20110390, { name: "10\u51CF\u4F24", bases: [2011106] }],
  [20110400, { name: "\u4E0D\u51CF\u4F24\u5192\u5B57\u8868\u6F14", bases: [2011108] }],
  [20110410, { name: "\u6D3B\u6C34", bases: [2011109] }],
  [20110420, { name: "\u6D74\u706B", bases: [2011110] }],
  [20110430, { name: "100\u51CF\u4F24", bases: [2011111] }],
  [20110440, { name: "\u795E\u79D8\u9B54\u6CD5", bases: [2011044] }],
  [20110450, { name: "\u7834\u9632", bases: [2011045] }],
  [20110460, { name: "\u53D7\u5230\u4F24\u5BB3\u964D\u4F4E30%", bases: [2011046] }],
  [20110461, { name: "\u89C4\u5219--\u53D7\u5230\u4F24\u5BB3\u964D\u4F4E30%", bases: [2011046] }],
  [20110462, { name: "\u53D7\u5230\u4F24\u5BB3\u964D\u4F4E20%", bases: [2011048] }],
  [20110480, { name: "\u89C4\u5219--\u53D7\u5230\u975E\u514B\u5236\u4F24\u5BB3\u964D\u4F4E20%", bases: [2011048, 2042005] }],
  [20110490, { name: "\u89C4\u5219--\u53D7\u5230\u975E\u514B\u5236\u4F24\u5BB3\u964D\u4F4E50%", bases: [2011049, 2042007] }],
  [20110500, { name: "\u89C4\u5219--\u9B54\u6CD5\u51CF\u5C1150", bases: [2011050] }],
  [20110510, { name: "\u89C4\u5219--\u9B54\u6CD5\u51CF\u5C11100", bases: [2011051] }],
  [20110520, { name: "\u89C4\u5219--\u53D7\u5230\u975E\u514B\u5236\u4F24\u5BB3\u964D\u4F4E100%", bases: [2011049, 2042007] }],
  [20110530, { name: "\u9ED1\u6697\u6C14\u606F", bases: [2011053, 2025008] }],
  [20110540, { name: "\u98CE\u5899", bases: [2011112] }],
  [20110550, { name: "\u9010\u9B42\u9E1F", bases: [2011114] }],
  [20110560, { name: "\u7EDD\u5BF9\u79E9\u5E8F", bases: [2011115] }],
  [20111160, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011116] }],
  [20111170, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011117] }],
  [20111180, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011118] }],
  [20111190, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011119] }],
  [20111200, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011120] }],
  [20111210, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011121] }],
  [20111220, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011122] }],
  [20111230, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011123] }],
  [20111240, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011124] }],
  [20111250, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011125] }],
  [20111260, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011126] }],
  [20111270, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011127] }],
  [20111280, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011128] }],
  [20111290, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011129] }],
  [20111300, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011130] }],
  [20111310, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011131] }],
  [20111320, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011132] }],
  [20111330, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011133] }],
  [20111340, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E25%", bases: [2011134] }],
  [20111350, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011135] }],
  [20111360, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011136] }],
  [20111370, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011137] }],
  [20111380, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011138] }],
  [20111390, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011139] }],
  [20111400, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011140] }],
  [20111410, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011141] }],
  [20111420, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011142] }],
  [20111430, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011143] }],
  [20111440, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011144] }],
  [20111450, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011145] }],
  [20111460, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011146] }],
  [20111470, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011147] }],
  [20111480, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011148] }],
  [20111490, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011149] }],
  [20111500, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011150] }],
  [20111510, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011151] }],
  [20111520, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011152] }],
  [20111530, { name: "\u53D7\u523018\u7CFB\u4F24\u5BB3\u964D\u4F4E40%", bases: [2011153] }],
  [20130010, { name: "\u504F\u632F", bases: [2013001] }],
  [20130020, { name: "\u7BB1\u5B50", bases: [2013002, 2013003] }],
  [20150010, { name: "\u8F7B\u76C8", bases: [2015001] }],
  [20150020, { name: "\u53CC\u6781", bases: [2015002] }],
  [20150030, { name: "\u84C4\u80FD\u5B8C\u6BD5", bases: [2015003] }],
  [20150040, { name: "\u8FC7\u8F7D\u5F3A\u5316", bases: [2015004] }],
  [20150050, { name: "\u84C4\u7535", bases: [2015005] }],
  [20150060, { name: "\u53CC\u5203", bases: [2015006] }],
  [20150061, { name: "\u516D\u6B21\u56DE\u8DEF", bases: [2015006] }],
  [20150070, { name: "\u8FC7\u8F7D", bases: [2015007] }],
  [20150071, { name: "\u567C\u556A", bases: [2015007] }],
  [20150080, { name: "\u79EF\u84C4", bases: [2015008] }],
  [20170010, { name: "\u6CBB\u7597\u5370\u8BB0", bases: [2017003] }],
  [20170011, { name: "\u5149\u5408\u5370\u8BB0", bases: [2017001] }],
  [20170012, { name: "\u5149\u5408\u5370\u8BB0", bases: [2017001] }],
  [20170020, { name: "\u56DE\u73AF\u95EA\u7535", bases: [2017002] }],
  [20170021, { name: "\u56DE\u73AF\u95EA\u7535", bases: [2017002] }],
  [20170030, { name: "\u518D\u751F", bases: [2017003] }],
  [20170031, { name: "\u86EE\u6A2A", bases: [2017006] }],
  [20170040, { name: "\u6C34\u7CFB\u53CB\u5584", bases: [2017004] }],
  [20170050, { name: "\u5730\u6E90\u529B", bases: [2017005] }],
  [20170060, { name: "\u9ED1\u9B54\u6CD5\uFF0C\u6BCF\u56DE\u5408\u6302\u626315%\u6700\u5927\u751F\u547D\u7684buff", bases: [2017022] }],
  [20170080, { name: "\u8D85\u751F\u957F", bases: [2017008] }],
  [20170090, { name: "\u76D8\u4E98", bases: [2017009] }],
  [20170100, { name: "\u518D\u751F-\u6BCF\u56DE\u5408\u91CD\u7F6E", bases: [2017010] }],
  [20170110, { name: "\u5730\u7CFB\u53CB\u5584", bases: [2017011] }],
  [20170130, { name: "\u80FD\u91CF\u8870\u9000", bases: [2017013, 2017014] }],
  [20170150, { name: "\u9996\u9886\u6076\u9B54\u72FC--\u56DE\u5408\u7ED3\u675F\u5168\u4F53\u8D4B\u4E88", bases: [2017015] }],
  [20170160, { name: "\u80FD\u91CF\u5145\u76C8", bases: [2017016] }],
  [20170170, { name: "\u6062\u590D\u80FD\u91CF", bases: [2017017] }],
  [20170200, { name: "\u6BCF\u4E2A\u56DE\u5408\u7ED3\u675F\uFF0C \u56DE\u884010%", bases: [2017020] }],
  [20170201, { name: "\u6BCF\u4E2A\u56DE\u5408\u7ED3\u675F\uFF0C \u56DE\u88405%", bases: [3e6] }],
  [20170202, { name: "\u6BCF\u4E2A\u56DE\u5408\u7ED3\u675F\uFF0C \u56DE\u884020%", bases: [3000001] }],
  [20170210, { name: "\u654C\u4EBA\u56DE\u5408\u7ED3\u675F\u635F\u5931\u80FD\u91CF\uFF0C\u635F\u5931\u503C=\u53CC\u65B9\u91CA\u653E\u6280\u80FD\u7684\u80FD\u8017\u4E4B\u5DEE", bases: [2017021] }],
  [20170250, { name: "\u6BCF\u56DE\u5408\u7ED3\u675F\uFF0C\u83B7\u5F97\u589E\u5F3A\uFF1A\u589E\u52A010\u5A01\u529B", bases: [2017025] }],
  [20170260, { name: "\u72EC\u773C\u602A", bases: [2017026] }],
  [20170270, { name: "\u6563\u70ED", bases: [2017027] }],
  [20170271, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u635F\u59311\u80FD\u91CF", bases: [2017027] }],
  [20170280, { name: "\u7ED3\u675F\u65F6\uFF0C\u654C\u4EBA\u635F\u59311\u80FD\u91CF", bases: [2017028] }],
  [20170290, { name: "\u56DE\u5408\u5F00\u59CB\uFF0C\u81EA\u5DF1\u7684\u6280\u80FD\u987A\u5E8F\u968F\u673A\u6253\u4E71", bases: [2017029] }],
  [20170300, { name: "\u83CA\u82B1\u68A8", bases: [2017030] }],
  [20170310, { name: "\u5267\u60C5\u88AB\u52A8--\u56DE\u5408\u7ED3\u675F\u83B7\u5F971\u5C42\u6124\u6012", bases: [2017031] }],
  [20170320, { name: "\u654C\u4EBA\u6BCF\u67091\u5C42\u6BD2\u6548\u679C\uFF0C\u8FDE\u51FB\u6280\u80FD\u8FDE\u51FB\u6B21\u6570+1", bases: [2017032] }],
  [20170330, { name: "\u561F\u561F\u7172", bases: [2017033] }],
  [20170340, { name: "\u5F53\u654C\u4EBA\u62E5\u67093\u5C42\u4EE5\u4E0A\u51BB\u7ED3\u6548\u679C\u65F6\uFF0C\u65E0\u6CD5\u88AB\u66F4\u6362\u4E0B\u573A", bases: [2017034, 2017035] }],
  [20170350, { name: "\u5F53\u654C\u4EBA\u62E5\u67093\u5C42\u4EE5\u4E0A\u51BB\u7ED3\u6548\u679C\u65F6\uFF0C\u65E0\u6CD5\u88AB\u66F4\u6362\u4E0B\u573A", bases: [2017035] }],
  [20170360, { name: "\u51CF\u80A5\u732B", bases: [2017036] }],
  [20170370, { name: "\u8FF7\u8FF7\u773C", bases: [2017037] }],
  [20170380, { name: "\u7535\u52A8\u957F\u9888\u9E7F", bases: [2017038] }],
  [20170390, { name: "\u96F7\u9E23\u5C0F\u5B50", bases: [2017039] }],
  [20170410, { name: "\u9ED1\u9B54\u6CD5\u81EA\u6740\u79EF\u7D2F+\u514D\u75AB\u5439\u98DE", bases: [2017041, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020] }],
  [20170420, { name: "\u673A\u68B0\u65B9\u65B9", bases: [2017046] }],
  [20170421, { name: "\u673A\u68B0\u65B9\u65B9", bases: [2017050] }],
  [20170510, { name: "\u5E15\u5C14\u8428\u65AF", bases: [2017051] }],
  [20170520, { name: "\u5E15\u5C14\u8428\u65AF", bases: [2017052] }],
  [20170530, { name: "\u51B0\u94BB", bases: [2017053] }],
  [20170540, { name: "\u53CC\u9762\u9F13", bases: [2017054] }],
  [20170550, { name: "\u610F\u5FF5\u7A7A\u95F4", bases: [2017055] }],
  [20170560, { name: "\u9996\u9886\u7ED9\u654C\u4EBA\u56DE\u590D\u80FD\u91CF", bases: [2017056] }],
  [20170570, { name: "\u866B\u7CFB\u8FDE\u51FB\u6346\u7ED1", bases: [2017057] }],
  [20170580, { name: "\u8D39\u66FC", bases: [2017058] }],
  [20170590, { name: "\u8D1D\u53E4\u65AF", bases: [2017059] }],
  [20170600, { name: "\u8D1D\u53E4\u65AF", bases: [2017064] }],
  [20170610, { name: "\u6E05\u7A7A\u80FD\u91CF", bases: [2017065] }],
  [20170620, { name: "\u6E05\u7A7A\u80FD\u91CF", bases: [2017066] }],
  [20170630, { name: "\u6E05\u7A7A\u80FD\u91CF", bases: [2017067] }],
  [20170640, { name: "\u5206\u4EAB", bases: [2017068] }],
  [20170650, { name: "\u5267\u60C5\u7528\u88AB\u52A8\u2014\u2014\u56DE\u5408\u7ED3\u675F\u7ED9\u81EA\u5DF1\u4E00\u4E2A\u65E0\u6CD5\u4E0A\u573A", bases: [2017069] }],
  [20170660, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u56DE\u5408\u7ED3\u675F\u56DE\u6EE1\u80FD\u91CF", bases: [2017017] }],
  [20170700, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u56DE\u5408\u7ED3\u675F\u8FDE\u51FB\u6570\u52A01", bases: [2017070] }],
  [20170710, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u56DE\u5408\u7ED3\u675F\u83B7\u5F97\u53D8\u6362\u6280\u80FD", bases: [2017071] }],
  [20170720, { name: "\u7ED2\u7ED2", bases: [2017072] }],
  [20170730, { name: "\u7280\u725B\u9E1F", bases: [2017073] }],
  [20170740, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u56DE\u5408\u7ED3\u675F\u83B7\u5F97\u53D8\u6362\u6280\u80FD", bases: [2017074] }],
  [20170750, { name: "\u56DE\u5408\u672B\u56DE10\u80FD\u91CF", bases: [2017075] }],
  [20170760, { name: "\u6BCF\u56DE\u5408\u83B7\u5F97\u840C\u5316\u6807\u8BB0", bases: [2017076] }],
  [20170770, { name: "\u975E\u5E7B\u7CFB\u6280\u80FD\u80FD\u8017-2", bases: [2017077] }],
  [20170780, { name: "\u8425\u517B\u6DB2\u6CE120\u5A01\u529B", bases: [2017079] }],
  [20170800, { name: "\u5FEB\u901F\u751F\u957F", bases: [2017080] }],
  [20170810, { name: "\u7389\u77F3\u4FF1\u711A", bases: [2017081] }],
  [20170820, { name: "\u6BCF\u56DE\u5408\u968F\u673A\u6280\u80FD\u80FD\u8017-1", bases: [2017082] }],
  [20170830, { name: "\u6BCF\u56DE\u5408\u8D4B\u4E88\u654C\u65B91\u5C42\u661F\u9668", bases: [2017083] }],
  [20170840, { name: "\u666E", bases: [2017084] }],
  [20170850, { name: "\u8349", bases: [2017085] }],
  [20170860, { name: "\u706B", bases: [2017086] }],
  [20170870, { name: "\u6C34", bases: [2017087] }],
  [20170880, { name: "\u5149", bases: [2017088] }],
  [20170890, { name: "\u571F", bases: [2017089] }],
  [20170900, { name: "\u77F3", bases: [2017090] }],
  [20170910, { name: "\u51B0", bases: [2017091] }],
  [20170920, { name: "\u9F99", bases: [2017092] }],
  [20170930, { name: "\u7535", bases: [2017093] }],
  [20170940, { name: "\u6BD2", bases: [2017094] }],
  [20170950, { name: "\u866B", bases: [2017095] }],
  [20170960, { name: "\u6B66", bases: [2017096] }],
  [20170970, { name: "\u7FFC", bases: [2017097] }],
  [20170980, { name: "\u840C", bases: [2017098] }],
  [20170990, { name: "\u5E7D", bases: [2017099] }],
  [20171e3, { name: "\u6076\u9B54", bases: [2017100] }],
  [20171010, { name: "\u673A\u68B0", bases: [2017101] }],
  [20171020, { name: "\u5E7B", bases: [2017102] }],
  [20171030, { name: "\u8D4B\u4E88\u76EE\u6807\u51CF\u901F\u5EA6", bases: [2017103] }],
  [20171040, { name: "\u8D4B\u4E88\u5BF9\u624B\u589E\u76CA", bases: [2017104] }],
  [20171050, { name: "\u8D4B\u4E88\u5BF9\u624B\u5370\u8BB0", bases: [2017105] }],
  [20171060, { name: "\u56DE\u5408\u672B\u91CD\u65B0\u5165\u573A", bases: [2017106] }],
  [20171061, { name: "\u83B7\u5F97\u8FC7\u8F7D", bases: [2017181] }],
  [20171070, { name: "\u573A\u4E0B\u840C\u5316", bases: [2017107] }],
  [20171080, { name: "\u5360\u4F4D", bases: [2017108] }],
  [20171090, { name: "\u5360\u4F4D", bases: [2017109] }],
  [20171100, { name: "\u5360\u4F4D", bases: [2017110] }],
  [20171110, { name: "\u5360\u4F4D", bases: [2017111] }],
  [20171120, { name: "\u5360\u4F4D", bases: [2017112] }],
  [20171130, { name: "\u5360\u4F4D", bases: [2017113] }],
  [20171140, { name: "\u5360\u4F4D", bases: [2017114] }],
  [20171150, { name: "\u5360\u4F4D", bases: [2017115] }],
  [20171160, { name: "\u5360\u4F4D", bases: [2017116] }],
  [20171170, { name: "\u5360\u4F4D", bases: [2017117] }],
  [20171180, { name: "\u6BCF\u56DE\u5408\u56DE7\u80FD\u91CF", bases: [2017118] }],
  [20171190, { name: "\u56DE\u5408\u672B\u7ED9\u5A01\u529B\u7FFB\u500D", bases: [2017119] }],
  [20171200, { name: "\u8D4B\u4E88\u654C\u65B9\u6240\u6709\u4EBA\u68C0\u6D4B\u6807\u8BB0", bases: [2017120] }],
  [20171210, { name: "\u795E\u79D8\u4EEA\u5F0F", bases: [2017120] }],
  [20171220, { name: "\uFF08\u5E9F\u5F03\uFF09\u4E91\u884C\u96E8\u65BD\uFF1A\u8840\u91CF\u9AD8\u4E8E50%\u65F6\uFF0C\u9020\u6210\u4F24\u5BB3\u63D0\u534730%\uFF1B\u8840\u91CF\u4F4E\u4E8E50%\u65F6\uFF0C\u53D7\u5230\u4F24\u5BB3\u63D0\u534730%", bases: [2017122] }],
  [20171230, { name: "\u6BCF\u56DE\u5408\u51BB\u7ED3", bases: [2017123] }],
  [20171240, { name: "\u89C4\u5219-\u56DE\u5408\u7ED3\u675F\u83B7\u5F971\u5C42\u661F\u9668+\u56DE\u8840", bases: [2017124, 2017020] }],
  [20171250, { name: "\u56DE\u5408\u7ED3\u675F\u7ED9\u81EA\u5DF1\u4E00\u4E2A\u9632\u5FA1", bases: [2017125] }],
  [20171260, { name: "\u5267\u60C5-\u56DE\u5408\u7ED3\u675F\u7ED9\u81EA\u5DF1\u4E00\u4E2A\u9003\u8DD1", bases: [2017126] }],
  [20171270, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u5C5E\u6027\u589E\u52A0", bases: [2017127] }],
  [20171280, { name: "\u89C4\u5219--\u6BCF\u56DE\u5408\u50771\u80FD\u91CF", bases: [2017128] }],
  [20171290, { name: "\u6BCF\u56DE\u5408\u53D8\u6280\u80FD", bases: [2017129] }],
  [20171300, { name: "\u6BCF\u56DE\u5408\u653B\u51FB\u964D\u4F4E10%", bases: [2017130] }],
  [20171310, { name: "\u6BCF\u56DE\u5408\u68C0\u6D4B\u6C34\u7CFB\u6807\u8BB0", bases: [2017131] }],
  [20171320, { name: "\u6BCF\u56DE\u5408\u5931\u53BB2\u80FD\u529B", bases: [2017132] }],
  [20171330, { name: "\u6240\u6709\u53CB\u519B\u83B7\u5F9799\u80FD\u91CF\u548C\u65E0\u80FD\u91CF\u4E0A\u9650", bases: [2017133, 2017134] }],
  [20171350, { name: "\u6240\u6709\u53CB\u519B\u521D\u59CB\u80FD\u529B\u4E3A0", bases: [2017135, 2017136] }],
  [20171370, { name: "\u73A9\u5BB6\u7CBE\u7075\u5931\u53BB20%\u751F\u547D", bases: [2017137] }],
  [20171380, { name: "\u5730\u65B9\u7CBE\u7075\u56DE\u590D20%\u751F\u547D", bases: [2017138] }],
  [20171381, { name: "GM", bases: [2017138, 2017138, 2017138, 2017138, 2017138] }],
  [20171390, { name: "npc\u6311\u6218--\u6BCF\u56DE\u5408\u968F\u673A\u4E00\u4E2A\u6280\u80FD\u80FD\u8017-3", bases: [2017139] }],
  [20171400, { name: "NPC\u6311\u6218--\u9ED1\u8863\u4EBA\u7C7B\u6076\u9B54\u72FC\u7ED9\u4E0E", bases: [2017140] }],
  [20171410, { name: "\u5165\u68A6", bases: [2017141] }],
  [20171420, { name: "\u5669\u68A6", bases: [2017142] }],
  [20171430, { name: "\u68A6\u9B47", bases: [2017143] }],
  [20171440, { name: "\u8D4B\u4E88\u9A71\u6563\u72C2\u66B4\u6807\u8BB0", bases: [2017144] }],
  [20171450, { name: "\u8D4B\u4E88\u9A71\u6563\u72C2\u66B4\u6807\u8BB0", bases: [2017145] }],
  [20171460, { name: "\u8D4B\u4E88\u9A71\u6563\u72C2\u66B4\u6807\u8BB0", bases: [2017146] }],
  [20171470, { name: "\u56DE\u5408\u672B\u79BB\u573A", bases: [2017147] }],
  [20171480, { name: "\u89C4\u5219--\u6BCF\u56DE\u5408\u968F\u673A\u83B7\u5F971\u4E2A\u589E\u76CA", bases: [2017148] }],
  [20171490, { name: "\u5E03\u514B\u695E\u5CA9\u9A71\u6563\u5A01\u529B\u8D4B\u4E88", bases: [2017149] }],
  [20171510, { name: "\u56DE\u5408\u672B\u83B7\u5F97\u51CF5\u80FD\u8017", bases: [2017151] }],
  [20171520, { name: "\u6BCF\u56DE\u5408\u68C0\u6D4B\u654C\u65B9\u662F\u5426\u6709\u5370\u8BB0", bases: [2017152] }],
  [20171530, { name: "\u6BCF\u56DE\u5408\u5077\u53D6\u4E00\u5C42\u5370\u8BB0", bases: [2017153] }],
  [20171540, { name: "\u8D4B\u4E88\u9A71\u6563\u5370\u8BB0", bases: [2017154] }],
  [20171550, { name: "\u5962\u4F88", bases: [2017155, 2017156] }],
  [20171570, { name: "\u56DE\u5408\u672B\u7D27\u6025\u8131\u79BB", bases: [2017157] }],
  [20171580, { name: "\u83B7\u5F9710\u80FD\u91CF", bases: [2017158] }],
  [20171590, { name: "\u884C\u52A8\u540E\u9A71\u6563\u7269\u653B\u62A4\u4E3B\u72AC", bases: [2017159] }],
  [20171600, { name: "\u884C\u52A8\u540E\u9A71\u6563\u7269\u653B\u62A4\u4E3B\u72AC\u9996\u9886", bases: [2017160] }],
  [20171610, { name: "\u7ED3\u675F\u65F6\uFF0C\u654C\u4EBA\u635F\u59312\u80FD\u91CF", bases: [2017161] }],
  [20171620, { name: "\u6BCF\u56DE\u5408\u9996\u9886dot\u6807\u8BB0", bases: [2017162] }],
  [20171630, { name: "\u6062\u590D1%\u751F\u547D", bases: [2017163] }],
  [20171640, { name: "\u56DE\u5408\u672B\u68C0\u6D4B\u80FD\u91CF\u5730\u9F20", bases: [2017164] }],
  [20171660, { name: "\u56DE\u5408\u672B\u79BB\u573A", bases: [2017166] }],
  [20171670, { name: "\u5954\u6CE2\u547D", bases: [2017167] }],
  [20171671, { name: "\u54E8\u5175", bases: [2017167] }],
  [20171680, { name: "\u56DE\u5408\u672B\u52A0\u7269\u9632\u51CF\u901F\u5EA6", bases: [2017168] }],
  [20171690, { name: "\u8D4B\u4E88\u68C0\u6D4B\u871C\u679C\u7075\u6807\u8BB0", bases: [2017169] }],
  [20171700, { name: "\u56DE\u5408\u672B\u52A0\u653B\u51FB", bases: [2017170] }],
  [20171710, { name: "\u56DE\u5408\u672B\u79BB\u573A", bases: [2017171] }],
  [20171720, { name: "\u504F\u632F", bases: [2017172, 2017179] }],
  [20171730, { name: "\u53EF\u70E4\u6C6A", bases: [2017173, 2017174] }],
  [20171740, { name: "\u53EF\u70E4\u6C6A", bases: [2017174] }],
  [20171750, { name: "\u56DE\u5408\u672B\u83B7\u5F97eff27", bases: [2017175] }],
  [20171760, { name: "\u56DE\u5408\u672B\u5370\u8BB0\u8F6C\u6BD2", bases: [2017176] }],
  [20171770, { name: "\u89C4\u5219--\u6BCF\u56DE\u5408\u9644\u52A01\u5C42\u6BD2\u5370\u8BB0", bases: [2017177] }],
  [20171780, { name: "\u7535\u78C1\u504F\u8F6C", bases: [2017178] }],
  [20171800, { name: "\u601D\u7EF4\u4E4B\u76FE", bases: [2017180] }],
  [20171820, { name: "\u504F\u632F\u9996\u9886", bases: [2017182, 2017183] }],
  [20171840, { name: "\u677E\u9F20", bases: [2017184] }],
  [20171850, { name: "\u677E\u9F20", bases: [2017185] }],
  [20171860, { name: "\u51B0\u94BB", bases: [2017186] }],
  [20171870, { name: "\u666E\u901A\u52A0\u5A01\u529B", bases: [2017187] }],
  [20171880, { name: "\u8349\u56DE\u8840", bases: [2017188, 2017188, 2017188] }],
  [20171881, { name: "\u8349\u56DE\u8840", bases: [2017188, 2017188] }],
  [20171890, { name: "\u706B\u707C\u70E7", bases: [2017189, 2017189, 2017189, 2017189] }],
  [20171891, { name: "\u706B\u707C\u70E7", bases: [2017189, 2017189, 2017189] }],
  [20171900, { name: "\u6C34\u80FD\u8017\u964D\u4F4E", bases: [2017190] }],
  [20171910, { name: "\u5149\u52A0\u9B54\u653B", bases: [2017191] }],
  [20171920, { name: "\u5CA9\uFF08\u5E9F\u5F03\uFF01\uFF09", bases: [2017192] }],
  [20171930, { name: "\u5730\u964D\u4F4E\u901F\u5EA6\u548C\u8FDE\u51FB", bases: [2017193] }],
  [20171940, { name: "\u51B0\u51BB\u7ED3", bases: [2017194, 2017194] }],
  [20171941, { name: "\u51B0\u51BB\u7ED3", bases: [2017194] }],
  [20171950, { name: "\u9F99\u964D\u4F4E\u9B54\u9632", bases: [2017195] }],
  [20171960, { name: "\u7535\u52A0\u901F", bases: [2017196] }],
  [20171970, { name: "\u6BD2\u4E2D\u6BD2", bases: [2017197, 2017197] }],
  [20171971, { name: "\u6BD2\u4E2D\u6BD2", bases: [2017197] }],
  [20171980, { name: "\u866B\u964D\u4F4E\u7269\u9632", bases: [2017198] }],
  [20171990, { name: "\u6B66\u63D0\u9AD8\u7269\u653B", bases: [2017199] }],
  [20172e3, { name: "\u7FFC\u52A0\u8FDE\u51FB", bases: [2017200] }],
  [20172010, { name: "\u840C\u63D0\u9AD8\u9B54\u9632", bases: [2017201] }],
  [20172020, { name: "\u5E7D\u6263\u80FD\u91CF", bases: [2017202, 2017202] }],
  [20172021, { name: "\u5E7D\u6263\u80FD\u91CF", bases: [2017202] }],
  [20172030, { name: "\u6076\u83B7\u5F97\u5438\u8840", bases: [2017203] }],
  [20172040, { name: "\u673A\u68B0\u63D0\u9AD8\u9632\u5FA1", bases: [2017204] }],
  [20172050, { name: "\u5E7B\u661F\u9668", bases: [2017205] }],
  [20172060, { name: "\u666E\u901A\u52A0\u5A01\u529B\u517D\u82B1\u857E", bases: [2017206] }],
  [20172070, { name: "\u8349\u56DE\u8840\u517D\u82B1\u857E", bases: [2017207] }],
  [20172080, { name: "\u706B\u707C\u70E7\u517D\u82B1\u857E", bases: [2017208] }],
  [20172090, { name: "\u6C34\u80FD\u8017\u964D\u4F4E\u517D\u82B1\u857E", bases: [2017209] }],
  [20172100, { name: "\u5149\u52A0\u9B54\u653B\u517D\u82B1\u857E", bases: [2017210] }],
  [20172110, { name: "\u5CA9\uFF08\u5E9F\u5F03\uFF01\uFF09\u517D\u82B1\u857E", bases: [2017211] }],
  [20172120, { name: "\u5730\u964D\u4F4E\u901F\u5EA6\u548C\u8FDE\u51FB\u517D\u82B1\u857E", bases: [2017212] }],
  [20172130, { name: "\u51B0\u51BB\u7ED3\u517D\u82B1\u857E", bases: [2017213] }],
  [20172140, { name: "\u9F99\u964D\u4F4E\u9B54\u9632\u517D\u82B1\u857E", bases: [2017214] }],
  [20172150, { name: "\u7535\u52A0\u901F\u517D\u82B1\u857E", bases: [2017215] }],
  [20172160, { name: "\u6BD2\u4E2D\u6BD2\u517D\u82B1\u857E", bases: [2017216] }],
  [20172170, { name: "\u866B\u964D\u4F4E\u7269\u9632\u517D\u82B1\u857E", bases: [2017217] }],
  [20172180, { name: "\u6B66\u63D0\u9AD8\u7269\u653B\u517D\u82B1\u857E", bases: [2017218] }],
  [20172190, { name: "\u7FFC\u52A0\u8FDE\u51FB\u517D\u82B1\u857E", bases: [2017219] }],
  [20172200, { name: "\u840C\u964D\u4F4E\u653B\u51FB\u517D\u82B1\u857E", bases: [2017220] }],
  [20172210, { name: "\u5E7D\u6263\u80FD\u91CF\u517D\u82B1\u857E", bases: [2017221] }],
  [20172220, { name: "\u6076\u83B7\u5F97\u5438\u8840\u517D\u82B1\u857E", bases: [2017222] }],
  [20172230, { name: "\u673A\u68B0\u63D0\u9AD8\u9632\u5FA1\u517D\u82B1\u857E", bases: [2017223] }],
  [20172240, { name: "\u5E7B\u661F\u9668\u517D\u82B1\u857E", bases: [2017224] }],
  [20172250, { name: "\u68F1\u955C\u7403", bases: [2017225] }],
  [20172260, { name: "\u68F1\u955C\u7403", bases: [2017226] }],
  [20172270, { name: "\u68F1\u955C\u7403", bases: [2017227] }],
  [20172280, { name: "\u52A0\u901F", bases: [2017228] }],
  [20172290, { name: "\u56DE\u8840\u56DE\u80FD", bases: [2017229] }],
  [20172300, { name: "\u52A0\u7269\u653B\u7269\u9632", bases: [2017230] }],
  [20172310, { name: "\u989D\u5916\u4F24\u5BB3", bases: [2017231] }],
  [20172320, { name: "\u52A0\u5A01\u529B", bases: [2017232] }],
  [20172330, { name: "\u964D\u4F4E\u80FD\u8017", bases: [2017233] }],
  [20172340, { name: "\u6C34\u6CE2\u672F", bases: [2017234] }],
  [20172350, { name: "\u51B2\u649E", bases: [2017235] }],
  [20172360, { name: "\u629B\u77F3", bases: [2017236] }],
  [20172370, { name: "\u89C4\u5219--\u6BCF\u56DE\u54081\u5C42\u52A0\u901F", bases: [2017237] }],
  [20172380, { name: "\u89C4\u5219--\u6BCF\u56DE\u54081\u5C42\u51CF\u901F", bases: [2017238] }],
  [20172390, { name: "\u89C4\u5219--\u6BCF\u56DE\u5408\u56DE\u8840", bases: [2017239] }],
  [20172400, { name: "B1\u6700\u7EC8\u6218--\u56DE\u5408\u7ED3\u675F\u6263\u7EE9\u70B9", bases: [2017240] }],
  [20172410, { name: "B1\u6700\u7EC8\u6218--\u56DE\u5408\u7ED3\u675F\u83B7\u5F97\u5F3A\u5316\uFF08\u53CC\u4EBA\u8001\u5E08\uFF09", bases: [2017241] }],
  [20172420, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u56DE\u590D30%\u751F\u547D", bases: [2017242] }],
  [20172430, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u56DE\u590D50%\u751F\u547D\u548C5\u80FD\u91CF", bases: [2017243] }],
  [20172440, { name: "\u9886\u5730\u8BD5\u70BC\u6CD5\u745E\u838E\u838E\u8BCD\u6761-\u6BCF\u56DE\u5408\u7ED3\u675F\uFF0C\u5168\u6280\u80FD\u80FD\u8017+2\uFF0C\u6280\u80FD\u5A01\u529B+20%", bases: [2017244] }],
  [20172450, { name: "\u5949\u732E\u5A01\u529B", bases: [2017245] }],
  [20172460, { name: "\u5949\u732E\u8FDE\u51FB", bases: [2017246] }],
  [20172470, { name: "\u5949\u732E\u4E2D\u6BD2", bases: [2017247] }],
  [20172480, { name: "\u5949\u732E\u80FD\u8017", bases: [2017248] }],
  [20172490, { name: "\u5949\u732E\u5438\u8840", bases: [2017249] }],
  [20172500, { name: "\u89C4\u5219--\u5267\u60C5--\u514D\u6B7B+50%\u751F\u547D", bases: [2017250] }],
  [20172510, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA", bases: [2017251] }],
  [20172520, { name: "\u6BCF\u56DE\u5408\u68C0\u6D4B\u53CC\u65B9\u529B\u7AED\u7CBE\u7075\u6570\u91CF", bases: [2017252] }],
  [20172530, { name: "\u6BCF\u56DE\u5408\u68C0\u6D4B\u53CC\u65B9\u529B\u7AED\u7CBE\u7075\u6570\u91CF", bases: [2017253] }],
  [20172540, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA1", bases: [2017254] }],
  [20172550, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA2", bases: [2017255] }],
  [20172560, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA3", bases: [2017256] }],
  [20172570, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA4", bases: [2017257] }],
  [20172580, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA5", bases: [2017258] }],
  [20172590, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u968F\u673A\u589E\u76CA6\uFF08\u5E9F\u5F03\uFF09", bases: [2017259] }],
  [20172600, { name: "\u6BCF\u56DE\u5408\u7ED3\u675F\u83B7\u5F97\u666E\u901A\u53D8\u7FFC\u7CFB", bases: [2017260] }],
  [20172610, { name: "\u9886\u5730\u8BD5\u70BC\u8BCD\u6761\uFF1A\u6BCF\u56DE\u5408\u5077\u53D6\u4E00\u5C42\u6548\u679C", bases: [2017261] }],
  [20172620, { name: "\u9A71\u6563\u6240\u6709\u840C\u5316", bases: [2017262] }],
  [20172630, { name: "\u9886\u5730\u8BD5\u70BC\u8BCD\u6761-\u6BCF\u5931\u53BB1\u70B9\u80FD\u91CF\uFF0C\u5BF9\u65B9\u5931\u53BB1\u70B9\u80FD\u91CF\uFF08\u8D4B\u4E88\u5BF9\u65B9\uFF09", bases: [2017263] }],
  [20172640, { name: "\u56DE\u5408\u672B\u83B7\u5F97\u5148\u624B+1", bases: [2017264] }],
  [20172650, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u96EA\u5929", bases: [2017265] }],
  [20172660, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u80FD\u8017+1", bases: [2017266] }],
  [20172670, { name: "\u89C4\u5219--\u56DE\u5408\u7ED3\u675F\u53D8\u6210\u5BF9\u65B9\u6280\u80FD", bases: [2017267, 2049033] }],
  [20172680, { name: "\u6BCF\u56DE\u5408\u672B\u6E05\u9664\u72FC\u738Bbuff", bases: [2017268] }],
  [20172700, { name: "\u6BCF\u56DE\u5408\u672B\u8D4B\u4E8820100091", bases: [2017270] }],
  [20172710, { name: "pvpce\u964D\u53CC\u653B", bases: [2017271] }],
  [20172720, { name: "pvpce\u51CFcd", bases: [2017272] }],
  [20172730, { name: "\u83CA\u82B1\u68A8\u8D4B\u4E88buff", bases: [2017273] }],
  [20172740, { name: "\u5C0F\u76AE\u7403", bases: [2017274] }],
  [20172760, { name: "\u9A71\u6563\u677E\u9F20\u56E4\u79EF\u7279\u6027", bases: [2017276] }],
  [20190010, { name: "\u9632\u5FA1--\u88AB\u653B\u51FB", bases: [2019001] }],
  [20190020, { name: "\u51B0\u76FE-\u88AB\u653B\u51FB", bases: [2019002] }],
  [20190030, { name: "\u7F6E\u6362\u53CD\u5E94", bases: [2019003] }],
  [20190040, { name: "\u5BD2\u51B7\u76AE\u80A4", bases: [2019004] }],
  [20190050, { name: "\u706B\u76FE-\u88AB\u653B\u51FB", bases: [2019005] }],
  [20190060, { name: "\u5D0E\u5C96\u5916\u58F3", bases: [2019006] }],
  [20190070, { name: "\u5BD2\u51B0\u5C4F\u969C", bases: [2019007] }],
  [20190080, { name: "\u6076\u989C", bases: [2019008] }],
  [20190090, { name: "\u6076\u9B54\u4F4E\u8BED", bases: [2019009] }],
  [20190100, { name: "\u77FF\u6676\u866B", bases: [2019010] }],
  [20190110, { name: "\u51B0\u5316", bases: [2019011] }],
  [20190120, { name: "\u5947\u5E7B\u9677\u9631", bases: [2019012] }],
  [20190130, { name: "\u5E7B\u969C", bases: [2019013] }],
  [20190140, { name: "\u7B49\u4EF7\u4EA4\u6362", bases: [2019014] }],
  [20190150, { name: "\u51B0\u5929\u96EA\u5730", bases: [2019015] }],
  [20190160, { name: "\u5149\u62B9\u9664\u7CFB\u522B", bases: [2019016] }],
  [20190170, { name: "\u6CE1\u6CAB\u5E7B\u5F71", bases: [2019017] }],
  [20190180, { name: "\u523A\u80A4", bases: [2019018] }],
  [20190190, { name: "\u55DC\u75DB", bases: [2019019] }],
  [20190200, { name: "7190400", bases: [2019020] }],
  [20190210, { name: "\u8D85\u97F3\u969C", bases: [2019021] }],
  [20190220, { name: "\u6DE4\u6CE5\u8868\u76AE", bases: [2019022] }],
  [20190230, { name: "\u51B0\u6676\u5316", bases: [2019023] }],
  [20190240, { name: "\u96EA\u66FF\u8EAB", bases: [2019024] }],
  [20190250, { name: "\u5927\u7B28\u86CB", bases: [2019025] }],
  [20190260, { name: "7001019", bases: [2019026] }],
  [20190270, { name: "\u6817\u5B50\u58F3", bases: [2019027] }],
  [20190280, { name: "\u62B5\u6297\u65F6\uFF0C\u4E0B\u56DE\u5408\u80FD\u8017-5", bases: [2019028] }],
  [20190290, { name: "\u6CE1\u6CAB\u5E7B\u5F71", bases: [2019029] }],
  [20190300, { name: "\u6012\u706B\u4E2D\u70E7", bases: [2019030, 2019031] }],
  [20190320, { name: "\u5C06\u566C\u722A\u7F29", bases: [2019032] }],
  [20190330, { name: "\u53D7\u4F24\u540E\u7981\u56DE\u80FD", bases: [2019033] }],
  [20190340, { name: "\u96C6\u4E2D", bases: [2019034] }],
  [20190350, { name: "\u53EF\u70E4\u6C6A2", bases: [2019035] }],
  [20190360, { name: "\u7EAF\u51C0", bases: [2023115, 2019042, 2019039] }],
  [20190370, { name: "\u575A\u97E7\u94E0\u7532", bases: [2019037] }],
  [20190380, { name: "\u7ED9\u4F24\u5BB3\u6765\u6E90\u4E00\u4E2A\u653B\u51FB\u540E\u53D8\u5316\u654C\u65B9\u6280\u80FD", bases: [2019038] }],
  [20190400, { name: "\u73B3\u9F9F", bases: [2019040] }],
  [20210010, { name: "\u5544\u51FB--\u5148\u624B", bases: [2021001] }],
  [20210020, { name: "\u6247\u98CE--\u5148\u624B", bases: [2021002] }],
  [20210030, { name: "\u5148\u6253", bases: [2021003] }],
  [20210040, { name: "\u98CE\u8D77\u5370\u8BB0", bases: [2021004] }],
  [20210042, { name: "\u98CE\u8D77\u5370\u8BB0", bases: [2021004] }],
  [20210050, { name: "\u987A\u98CE", bases: [2021005] }],
  [20210051, { name: "\u6247\u98CE--\u5148\u624B", bases: [2021005] }],
  [20210060, { name: "\u84C4\u52BF\u5370\u8BB0", bases: [2032039, 2023116, 2023116, 2023116] }],
  [20210061, { name: "\u84C4\u52BF\u5370\u8BB0", bases: [2032039, 2023116, 2023116, 2023116] }],
  [20210070, { name: "\u7834\u7A7A", bases: [2021007] }],
  [20210071, { name: "\u89C4\u5219--\u5148\u624B\u653B\u51FB\u4F24\u5BB3\u589E\u52A050%", bases: [2021007] }],
  [20210100, { name: "\u9886\u5730\u8BD5\u70BC\u8BCD\u6761--\u6025\u4E0D\u53EF\u5F85--\u5148\u624B\u653B\u51FB\u4F24\u5BB3\u589E\u52A0200%", bases: [2021010] }],
  [20220010, { name: "\u8425\u517B\u5747\u8861", bases: [2022001] }],
  [20220020, { name: "\u8FC7\u5EA6\u6108\u5408", bases: [2022002] }],
  [20230010, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023001] }],
  [20230020, { name: "\u653B\u51FB\u5370\u8BB0", bases: [2023002] }],
  [20230021, { name: "\u653B\u51FB\u5370\u8BB0", bases: [2023002] }],
  [20230022, { name: "\u653B\u51FB\u5370\u8BB0", bases: [2023002] }],
  [20230030, { name: "\u96E8\u5929--\u6C34\u7CFB\u5A01\u529B\u589E\u52A050%", bases: [2023003] }],
  [20230040, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023004] }],
  [20230050, { name: "\u4F24\u5BB3\u964D\u4F4E", bases: [2023005] }],
  [20230090, { name: "\u866B\u9E23\u5370\u8BB0", bases: [2023009] }],
  [20230100, { name: "\u5A01\u529B\u541E\u566C", bases: [2023010] }],
  [20230110, { name: "\u5A01\u529B\u541E\u566C", bases: [2023011] }],
  [20230120, { name: "\u84C4\u7535", bases: [2023012] }],
  [20230130, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023013] }],
  [20230150, { name: "\u72B6\u6001\u63A5\u529B", bases: [2023015] }],
  [20230160, { name: "\u9CDE\u810A", bases: [2023016] }],
  [20230170, { name: "\u953B\u70BC\u5B8C\u6BD5", bases: [2023017, 2017007] }],
  [20230180, { name: "\u5A01\u529B\u63D0\u5347", bases: [2023018] }],
  [20230190, { name: "\u706B\u79CD", bases: [2023019] }],
  [20230200, { name: "\u66B4\u6012", bases: [2023020] }],
  [20230210, { name: "\u866B\u7CFB\u53CB\u5584", bases: [2023021] }],
  [20230220, { name: "\u8349\u7CFB\u53CB\u5584", bases: [2023022] }],
  [20230230, { name: "\u7130\u80C6", bases: [2023023] }],
  [20230240, { name: "\u805A\u80FD", bases: [2023024] }],
  [20230250, { name: "\u86DB\u7F51", bases: [2023025] }],
  [20230260, { name: "\u98DF\u8349\u5927\u519B", bases: [2023026] }],
  [20230270, { name: "\u751F\u547D\u620F\u6CD5", bases: [2023027] }],
  [20230280, { name: "\u6BD2\u5C3E", bases: [2023028] }],
  [20230290, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023061] }],
  [20230291, { name: "\u4F24\u5BB3\u589E\u52A0\u5370\u8BB0", bases: [2023034] }],
  [20230300, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023074] }],
  [20230301, { name: "\u4F24\u5BB3\u589E\u52A0\u5370\u8BB0", bases: [2023074] }],
  [20230310, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023069] }],
  [20230320, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023029] }],
  [20230330, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023030] }],
  [20230331, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023061] }],
  [20230332, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023063] }],
  [20230333, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023065] }],
  [20230350, { name: "\u70ED\u8EAB", bases: [2023035] }],
  [20230351, { name: "\u5171\u9E23\u9B54\u6CD5-\u5A01\u529B\u7206\u53D1", bases: [2023032] }],
  [20230352, { name: "\u9488\u950B\u76F8\u5BF9", bases: [2023035] }],
  [20230353, { name: "\u5723\u706B\u9A91\u58EB", bases: [2023035] }],
  [20230354, { name: "\u5669\u68A6\u4E4B\u529B", bases: [2023035] }],
  [20230360, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023033] }],
  [20230370, { name: "\u8425\u517B\u4F9B\u7ED9", bases: [2023037] }],
  [20230380, { name: "\u78B0\u74F7", bases: [2023038] }],
  [20230390, { name: "\u4E07\u7269\u5F52\u4E00", bases: [2023039] }],
  [20230400, { name: "\u971C\u51BB", bases: [2023040] }],
  [20230410, { name: "\u6C34\u7CFB\u6280\u80FD\u4F1A\u4F7F\u654C\u4EBA\u8EAB\u4E0A\u7684\u4E2D\u6BD2\u6548\u679C\u5C42\u6570\u7FFB\u500D", bases: [2023041] }],
  [20230420, { name: "\u795D\u798F\u76FE", bases: [2023042] }],
  [20230430, { name: "\u5AC1\u7978", bases: [2023043] }],
  [20230440, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023044] }],
  [20230441, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023044] }],
  [20230442, { name: "\u751F\u957F", bases: [2023044] }],
  [20230443, { name: "\u6025\u6027\u5B50", bases: [2023044] }],
  [20230444, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023044] }],
  [20230445, { name: "\u6597\u6280", bases: [2023044, 2023044] }],
  [20230446, { name: "\u84B8\u6C7D\u81A8\u80C0", bases: [2023044] }],
  [20230447, { name: "\u5A01\u529B+10", bases: [2023044] }],
  [20230448, { name: "\u8D85\u7EA7\u7CD6\u679C\u5A01\u529B+10", bases: [2023044, 2023044, 2023044, 2023044, 2023044, 2023044] }],
  [20230450, { name: "\u706B\u7CFB\u653B\u51FB\u6280\u80FD\uFF0C\u5A01\u529B\u589E\u52A050%", bases: [2023045] }],
  [20230460, { name: "\u58EE\u80C6", bases: [2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002, 2001001, 2001002] }],
  [20230470, { name: "\u767D\u53D1\u61D2\u4EBA", bases: [2023047] }],
  [20230480, { name: "\u8EAB\u7ECF\u767E\u7EC3", bases: [2023048] }],
  [20230490, { name: "\u7ED2\u7ED2", bases: [2023049] }],
  [20230500, { name: "\u7280\u89D2\u9E1F", bases: [2023050] }],
  [20230510, { name: "\u6D77\u76D4\u866B", bases: [2023051] }],
  [20230520, { name: "\u51B0\u94BB", bases: [2023052] }],
  [20230530, { name: "\u795E\u5947\u79CD\u5B50", bases: [2023053] }],
  [20230540, { name: "\u4E13\u6CE8\u529B", bases: [2023054] }],
  [20230550, { name: "\u53CC\u9762\u9F13", bases: [2023055] }],
  [20230560, { name: "\u79FB\u9664\u53D8\u7BB1\u5B50", bases: [2023056] }],
  [20230570, { name: "\u5B9A\u5411\u7CBE\u70BC", bases: [2023057, 2023059] }],
  [20230571, { name: "\u51BB\u571F", bases: [2023057] }],
  [20230580, { name: "\u5E7D\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u5347%", bases: [2023058] }],
  [20230590, { name: "\u5730\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u5347%", bases: [2023059] }],
  [20230600, { name: "\u4F24\u5BB3\u589E\u52A0", bases: [2023063] }],
  [20230750, { name: "\u4F24\u5BB3\u964D\u4F4E", bases: [2023075] }],
  [20230760, { name: "\u4E13\u6CE8\u529B", bases: [2023076] }],
  [20230770, { name: "\u884C\u52A8\u4E24\u6B21", bases: [2023077] }],
  [20230780, { name: "\u5A01\u529B\u7FFB\u500D", bases: [2023078] }],
  [20230790, { name: "\u62E8\u6D6A\u9F13", bases: [2023079] }],
  [20230800, { name: "\u7164\u6E23\u8349", bases: [2023080] }],
  [20230810, { name: "\u5E94\u5BF9\uFF01\u95EA\u71C3", bases: [2023081] }],
  [20230820, { name: "\u5E94\u5BF9\uFF01\u7A81\u88AD", bases: [2023082] }],
  [20230830, { name: "\u5E94\u5BF9\uFF01\u5077\u88AD", bases: [2023083] }],
  [20230840, { name: "\u7075\u9B42\u707C\u4F24", bases: [2035049] }],
  [20230850, { name: "\u7075\u9B42\u707C\u4F24", bases: [2023085] }],
  [20230860, { name: "\u6D01\u7656", bases: [2023086] }],
  [20230870, { name: "\u6DF1\u5C42\u6C27\u5FAA\u73AF", bases: [2023087] }],
  [20230871, { name: "\u6DF1\u5C42\u6C27\u5FAA\u73AF", bases: [2023118] }],
  [20230880, { name: "\u5A01\u529B\u63D0\u5347", bases: [2023088] }],
  [20230890, { name: "\u5A01\u529B\u63D0\u5347", bases: [2023089] }],
  [20230900, { name: "\u5A01\u529B\u63D0\u5347", bases: [2023090] }],
  [20230910, { name: "\u975E\u5149\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u9AD825%", bases: [2023091] }],
  [20230911, { name: "\u975E\u5149\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u9AD825%\uFF08\u9996\u9886\u7528\uFF09", bases: [2023091] }],
  [20230920, { name: "\u5F97\u5BF8\u8FDB\u5C3A", bases: [2023092] }],
  [20230930, { name: "\u91CA\u653E\u6280\u80FD\u4EA7\u751F\u989D\u5916\u6548\u679C", bases: [2023093] }],
  [20230940, { name: "\u5723\u706B\u9A91\u58EB", bases: [2023094] }],
  [20230950, { name: "\u7075\u9B42\u71C3\u70E7", bases: [2023095] }],
  [20230960, { name: "\u5438\u80FD\u4E4B\u5203", bases: [2023096] }],
  [20230970, { name: "\u52A0\u7CFB\u522B\u5C42\u6570", bases: [2023097] }],
  [20230980, { name: "\u7A83\u5149\u868A", bases: [2023098] }],
  [20230990, { name: "\u7535\u5149\u706B\u77F3", bases: [2023099] }],
  [20231e3, { name: "\u51B0\u96EA\u96D5\u523B", bases: [2023100] }],
  [20231010, { name: "\u8349\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534720%", bases: [2023101] }],
  [20231020, { name: "\u706B\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534720%", bases: [2023102] }],
  [20231030, { name: "\u6C34\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534720%", bases: [2023103] }],
  [20231040, { name: "\u89C4\u5219--\u6B66\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534750%", bases: [2023104] }],
  [20231050, { name: "\u89C4\u5219--\u706B\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534750%", bases: [2023105] }],
  [20231060, { name: "\u6C34\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u9AD850%", bases: [2023106] }],
  [20231070, { name: "\u70ED\u8EAB", bases: [2023107] }],
  [20231080, { name: "\u7A79\u9876\u4E4B\u4E0B", bases: [2023108] }],
  [20231090, { name: "\u5149\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u534720%", bases: [2023109] }],
  [20231100, { name: "\u6D82\u9E26", bases: [2023110] }],
  [20231110, { name: "\u6D4B\u8BD5\u4E60\u6027--\u91CA\u653E\u6280\u80FD\u524D\u9003\u8DD1", bases: [2023111] }],
  [20231120, { name: "\u5E94\u5BF9\uFF01\u673A\u68B02", bases: [2023112] }],
  [20231130, { name: "\u6708\u7259\u96EA\u7CD5", bases: [2023113] }],
  [20231140, { name: "\u5A01\u529B\u63D0\u534750%", bases: [2023114] }],
  [20231170, { name: "\u6714\u591C\u4F0A\u8299", bases: [2023117] }],
  [20240010, { name: "\u5927\u5730\u4E4B\u5FC3", bases: [2024001] }],
  [20240020, { name: "\u6697\u9B54\u6CD5", bases: [2024002] }],
  [20240030, { name: "\u77F3\u5934\u5927\u9910", bases: [2024003] }],
  [20240040, { name: "\u4EC5\u6280\u80FD\u8840\u80FD\u4EE3\u507F", bases: [2024004] }],
  [20240050, { name: "\u4EC5\u6280\u80FD\u8840\u5FC5\u4EE3\u507F", bases: [2024005] }],
  [20250010, { name: "\u514B\u5236\u5370\u8BB0", bases: [2025001, 2025002, 2025003, 2025004, 2025005, 2025006] }],
  [20250070, { name: "\u589E\u4F2430%", bases: [2025007] }],
  [20270010, { name: "\u987A\u52BF", bases: [2027001] }],
  [20270020, { name: "\u523A\u6FC0\u6108\u5408", bases: [2027002] }],
  [20270030, { name: "\u6BD2\u7259", bases: [2027003] }],
  [20270040, { name: "\u5C3E\u76FE", bases: [2027004] }],
  [20280010, { name: "\u6D4B\u8BD528", bases: [2028001] }],
  [20290010, { name: "\u706B\u6012", bases: [2029001] }],
  [20290020, { name: "\u4E91\u884C\u96E8\u65BD", bases: [2029006, 2041008] }],
  [20290030, { name: "\u541E\u566C\u4F24\u5BB3\u5E73\u8861", bases: [2029003, 2029004, 2029005] }],
  [20300010, { name: "\u5168\u529B\u4E00\u51FB", bases: [2030001] }],
  [20310020, { name: "\u751F\u547D\u620F\u6CD5", bases: [2031002] }],
  [20320010, { name: "\u8052\u566A", bases: [2032001] }],
  [20320020, { name: "\u793A\u5F31", bases: [2032002] }],
  [20320030, { name: "\u5B9A\u8EAB\u6CD5", bases: [2032003] }],
  [20320040, { name: "\u6FC0\u6012", bases: [2032004] }],
  [20320050, { name: "\u6C34\u5203", bases: [2032005] }],
  [20320060, { name: "\u6C34\u6CE1\u76FE", bases: [2032006] }],
  [20320070, { name: "\u6E7F\u6DA6\u5370\u8BB0", bases: [2032007] }],
  [20320071, { name: "\u6E7F\u6DA6\u5370\u8BB0", bases: [2032007] }],
  [20320080, { name: "\u6C34\u5149", bases: [2032008] }],
  [20320090, { name: "\u51B0\u76FE", bases: [2032009] }],
  [20320100, { name: "\u51B0\u523A", bases: [2032010] }],
  [20320110, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032011] }],
  [20320120, { name: "\u51B0\u7CFB\u53CB\u5584", bases: [2032012] }],
  [20320130, { name: "\u80FD\u8017\u964D\u4F4E", bases: [2032013] }],
  [20320140, { name: "\u80FD\u8017\u964D\u4F4E", bases: [2032014] }],
  [20320150, { name: "\u80FD\u8017\u964D\u4F4E", bases: [2032015] }],
  [20320160, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032016] }],
  [20320161, { name: "\u96EA\u5F71\u5A03\u5A03", bases: [2032016] }],
  [20320170, { name: "\u5BD2\u51B7\u76AE\u80A4", bases: [2032017] }],
  [20320180, { name: "\u60A0\u6E38\uFF08\u51B0\uFF09", bases: [2032018] }],
  [20320190, { name: "\u60A0\u6E38\uFF08\u7FFC\uFF09", bases: [2032019] }],
  [20320200, { name: "\u60A0\u6E38\uFF08\u6C34\uFF09", bases: [2032020] }],
  [20320210, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032021] }],
  [20320211, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032002] }],
  [20320220, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032007] }],
  [20320221, { name: "\u4F0A\u96F7\u9F99", bases: [2032007] }],
  [20320222, { name: "\u6D04\u6E38", bases: [2032007] }],
  [20320223, { name: "\u4F0A\u96F7\u9F99\u80FD\u8017-1", bases: [2032007, 2032007, 2032007] }],
  [20320224, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032007] }],
  [20320225, { name: "\u6C34\u7FFC\u63A8\u8FDB", bases: [2032007] }],
  [20320226, { name: "\u73CA\u745A\u9AA8", bases: [2032007] }],
  [20320227, { name: "\u6D78\u6DA6", bases: [2032007] }],
  [20320228, { name: "\u6C34\u7FFC\u98DE\u5347", bases: [2032007] }],
  [20320230, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032023] }],
  [20320240, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032024] }],
  [20320241, { name: "\u8FDF\u6EDE", bases: [2032801] }],
  [20320242, { name: "\u7559\u5B66\u751F", bases: [2032024] }],
  [20320243, { name: "\u6D77\u679D\u679D\u73CA\u745A\u9AA8", bases: [2032024] }],
  [20320250, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032025] }],
  [20320251, { name: "\u53D1\u9709", bases: [2032025] }],
  [20320252, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032025] }],
  [20320260, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032026] }],
  [20320270, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032027, 2032027, 2032027, 2032027, 2032027, 2032027] }],
  [20320271, { name: "\u601D\u7EF4\u4E4B\u76FE", bases: [2032027, 2032027, 2032027, 2032027, 2032027] }],
  [20320280, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032028] }],
  [20320290, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032029] }],
  [20320300, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032802] }],
  [20320310, { name: "\u80FD\u8017\u589E\u52A0", bases: [2032031] }],
  [20320320, { name: "\u5171\u9E23\u9B54\u6CD5--\u6FC0\u6D3B\u80FD\u91CF", bases: [2032032] }],
  [20320330, { name: "\u6240\u6709\u6280\u80FD\u7684\u80FD\u8017\u56FA\u5B9A\u4E3A5", bases: [2032033] }],
  [20320340, { name: "\u677F\u677F\u58F3", bases: [2032034] }],
  [20320360, { name: "\u706B\u7CFB\u6280\u80FD\u80FD\u8017+3", bases: [2032036] }],
  [20320370, { name: "\u6C99\u66B4--\u5730\u7CFB\u6280\u80FD\u80FD\u8017-2", bases: [2032037] }],
  [20320380, { name: "\u5B88\u62A4\u8005", bases: [2032901] }],
  [20320381, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2032901] }],
  [20320390, { name: "\u7FFC\u7CFB\u6280\u80FD\u80FD\u8017-1", bases: [2032038] }],
  [20320400, { name: "\u6076\u610F\u9003\u79BB", bases: [2032039, 2032039, 2032039, 2032039] }],
  [20320410, { name: "\u76F2\u4ECE", bases: [2032040] }],
  [20320420, { name: "\u6D88\u6CE2\u5757", bases: [2032921] }],
  [20320430, { name: "\u6240\u6709\u6280\u80FD\u80FD\u8017-99", bases: [2032922] }],
  [20320440, { name: "\u653B\u51FB\u6280\u80FD\u80FD\u8017\u7FFB\u500D", bases: [2032923] }],
  [20320450, { name: "\u6240\u6709\u6280\u80FD\u80FD\u8017+5", bases: [2032924] }],
  [20320460, { name: "\u80FD\u8017\u964D\u4F4E", bases: [2032925] }],
  [20320470, { name: "\u5947\u601D\u5999\u60F3", bases: [2032903] }],
  [20320480, { name: "\u89C4\u5219--\u6240\u6709\u6280\u80FD\u80FD\u8017-30", bases: [2032048] }],
  [20320490, { name: "\u5730\u7CFB\u6280\u80FD\u80FD\u8017\u51CF\u534A", bases: [2032926] }],
  [20320500, { name: "\u89C4\u5219--\u672C\u56DE\u5408\u4F7F\u7528\u7684\u6280\u80FD\u80FD\u8017+2", bases: [2032050] }],
  [20320510, { name: "\u89C4\u5219--\u9632\u5FA1\u7C7B\u6280\u80FD\u80FD\u8017=0", bases: [2032051] }],
  [20330010, { name: "\u80CC\u88AD", bases: [2033001, 2050002] }],
  [20330020, { name: "\u7CBE\u795E\u7D27\u5F20", bases: [2033002] }],
  [20340010, { name: "\u91CD\u8F7D\u8377", bases: [2034001] }],
  [20340011, { name: "\u65E0\u6CD5\u6062\u590D\u80FD\u91CF", bases: [2034001] }],
  [20340020, { name: "\u9996\u9886\u5E03\u83B1\u514B--\u83B7\u53D6\u80FD\u91CF\u6548\u7387-2", bases: [2034002] }],
  [20340030, { name: "\u53CD\u5411\u4E24\u500D\u56DE\u8840", bases: [2034003] }],
  [20340040, { name: "\u65E0\u6CD5\u56DE\u80FD", bases: [2034004] }],
  [20340050, { name: "\u89C4\u5219--\u83B7\u53D6\u80FD\u91CF\u6548\u7387\u51CF\u534A", bases: [2034005] }],
  [20340060, { name: "\u51B0\u94BB", bases: [2001081] }],
  [20340070, { name: "\u89C4\u5219--\u83B7\u53D6\u80FD\u91CF\u65F6\uFF0C\u989D\u5916\u83B7\u5F972", bases: [2034007] }],
  [20350010, { name: "\u95EA\u7535\u8131\u79BB", bases: [2035001] }],
  [20350020, { name: "\u8FC5\u6377", bases: [2035002] }],
  [20350030, { name: "\u6C27\u5FAA\u73AF", bases: [2035003] }],
  [20350040, { name: "\u517B\u5206\u56DE\u6536", bases: [2035004] }],
  [20350050, { name: "\u6D6A\u6F6E", bases: [2035005] }],
  [20350060, { name: "\u6BD2\u6BD2\u7C89", bases: [2035006] }],
  [20350070, { name: "\u6BD2\u6BD2\u722A", bases: [2035007] }],
  [20350080, { name: "\u672A\u6765\u53EF\u671F", bases: [2035008] }],
  [20350090, { name: "\u517B\u7CBE\u84C4\u9510", bases: [2035009] }],
  [20350100, { name: "\u5F39\u7C27\u6B65", bases: [2035010] }],
  [20350110, { name: "\u5BD2\u51B7\u76AE\u80A4\u5BF9\u65B9", bases: [2035011] }],
  [20350120, { name: "\u51B7\u51B7\u68A6", bases: [2035012] }],
  [20350130, { name: "\u5BD2\u51B7\u76AE\u80A4", bases: [2035013] }],
  [20350140, { name: "\u5E7D\u706B", bases: [2035014] }],
  [20350150, { name: "\u6DF1\u5EA6\u7761\u7720", bases: [2035015] }],
  [20350160, { name: "\u866B\u606F", bases: [2035016] }],
  [20350170, { name: "\u84C4\u80FD\u7F8A\u6BDB", bases: [2035017] }],
  [20350180, { name: "\u52A9\u71C3", bases: [2035018] }],
  [20350200, { name: "\u6BD2\u8111\u888B", bases: [2035020] }],
  [20350220, { name: "\u56DE\u73AF\u95EA\u7535", bases: [2035022] }],
  [20350230, { name: "\u80FD\u91CF\u6062\u590D", bases: [2035023] }],
  [20350240, { name: "\u91CA\u653E\u6280\u80FD\u83B7\u5F97\u80FD\u91CF", bases: [2035024] }],
  [20350250, { name: "\u8346\u68D8\u5370\u8BB0", bases: [2035025] }],
  [20350260, { name: "\u78F7\u5149", bases: [2035026] }],
  [20350270, { name: "\u751F\u7269\u78B1", bases: [2035027] }],
  [20350280, { name: "\u5982\u5C3C\u7B26\u77F3", bases: [2035028] }],
  [20350290, { name: "\u51BB\u571F", bases: [2035029] }],
  [20350300, { name: "\u6BCF\u4F7F\u75281\u6B21\u7FFC\u7CFB\u6280\u80FD\uFF0C\u8FDE\u51FB\u6280\u80FD\u8FDE\u51FB\u6570+1", bases: [2035030] }],
  [20350310, { name: "\u653B\u51FB\u540E\u7ACB\u523B\u56DE\u5230\u80CC\u5305", bases: [2035073] }],
  [20350311, { name: "\u653B\u51FB\u540E\u7ACB\u523B\u56DE\u5230\u80CC\u5305\u4F18\u4F18", bases: [2035031] }],
  [20350320, { name: "\u8FF7\u8FF7\u773C", bases: [2035032] }],
  [20350330, { name: "\u7535\u52A8\u957F\u9888\u9E7F", bases: [2035033] }],
  [20350340, { name: "\u7275\u7EBF\u6728\u5076", bases: [2035034] }],
  [20350350, { name: "\u6EB6\u89E3\u6269\u6563", bases: [2035035] }],
  [20350360, { name: "\u6EB6\u89E3\u6269\u6563", bases: [2035036] }],
  [20350370, { name: "\u76EE\u7A7A", bases: [2035037] }],
  [20350380, { name: "\u91CA\u653E\u9632\u5FA1\u6280\u80FD\u540E\u840C\u5316", bases: [2035038] }],
  [20350390, { name: "\u4F7F\u7528\u51B0\u7CFB\u6280\u80FD\u540E\uFF0C\u5730\u7CFB\u6280\u80FD\u5A01\u529B\u63D0\u5347%", bases: [2035039] }],
  [20350400, { name: "\u95F4\u6B47\u5F0F\u8BAD\u7EC3", bases: [2035040] }],
  [20350420, { name: "\u4F7F\u7528\u5E7D\u7CFB\u6280\u80FD\uFF0C\u989D\u5916\u51CF\u5C11\u5BF9\u624B1\u80FD\u91CF\u3002", bases: [2035042] }],
  [20350430, { name: "\u6D01\u76561", bases: [2035043] }],
  [20350440, { name: "\u677F\u677F\u58F3", bases: [2035044] }],
  [20350450, { name: "\u6D6A\u6F6E", bases: [2035045] }],
  [20350451, { name: "\u6D6A\u6F6E", bases: [2035045] }],
  [20350460, { name: "\u9AD8\u6D53\u751F\u7269\u78B1", bases: [2035046] }],
  [20350470, { name: "\u5730\u8109", bases: [2035047] }],
  [20350480, { name: "\u7206\u71C3", bases: [2035048] }],
  [20350481, { name: "\u7206\u71C3", bases: [2035048] }],
  [20350500, { name: "\u65BD\u6CD5\u540E\u5439\u98DE", bases: [2035050] }],
  [20350510, { name: "\u5FEB\u901F\u65BD\u6BD2", bases: [2035051] }],
  [20350520, { name: "\u653B\u51FB\u6280\u80FD\u9A71\u6563\u654C\u65B9\u661F\u9668", bases: [2035052] }],
  [20350530, { name: "\u884C\u52A8\u540E\uFF0C\u5176\u4ED6\u6B66\u7CFB\u7CBE\u7075\u5165\u573A+\u901F\u5EA6", bases: [2035053] }],
  [20350540, { name: "\u884C\u52A8\u540E\uFF0C\u5176\u4ED6\u6B66\u7CFB\u7CBE\u7075\u5165\u573A+\u653B\u51FB", bases: [2035054] }],
  [20350550, { name: "\u884C\u52A8\u540E\uFF0C\u5176\u4ED6\u6B66\u7CFB\u7CBE\u7075\u5165\u573A+\u9632\u5FA1", bases: [2035055] }],
  [20350560, { name: "\u9996\u6B21\u91CA\u653E\u7684\u6280\u80FD\u83B7\u5F97\u8FC5\u6377", bases: [2035056] }],
  [20350570, { name: "\u91CA\u653E\u6280\u80FD\u540E\u6280\u80FD\u8FD8\u539F", bases: [2035057] }],
  [20350580, { name: "\u5730\u7CFB\u6280\u80FD\u9644\u52A0\u661F\u9668", bases: [2035058] }],
  [20350590, { name: "\u6CDB\u97F3\u5217", bases: [2035059] }],
  [20350600, { name: "\u52A0\u7CFB\u522B\u5C42\u6570", bases: [2035060] }],
  [20350610, { name: "\u661F\u4E91\u65C5\u8005", bases: [2035061] }],
  [20350620, { name: "\u89C4\u5219--\u91CA\u653E\u72B6\u6001\u7C7B\u6280\u80FD\uFF0C\u80FD\u91CF+2", bases: [2035062] }],
  [20350630, { name: "\u884C\u52A8\u540E\u7981\u6B62\u56DE\u80FD", bases: [2035063] }],
  [20350640, { name: "\u884C\u52A8\u540E1cd", bases: [2035064, 2035078] }],
  [20350650, { name: "\u805A\u80FD\u6280\u80FD\uFF0C\u989D\u5916\u6062\u590D5\u80FD\u91CF", bases: [2035065] }],
  [20350660, { name: "\u884C\u52A8\u540E\u53D8\u6280\u80FD", bases: [2035066] }],
  [20350670, { name: "\u666E\u901A\u7CFB\u884C\u52A8\u540E\u53D8\u6280\u80FD", bases: [2035067] }],
  [20350680, { name: "\u4EA4\u6362\u6BCF\u56DE\u5408\u91CA\u653E\u7684\u6280\u80FD", bases: [2035068] }],
  [20350690, { name: "\u51FA\u624B\u540E\u654C\u65B9\u8FD4\u573A", bases: [2035069] }],
  [20350700, { name: "\u4F7F\u7528\u9632\u5FA1\u6280\u80FD\u540E\uFF0C\u83B7\u5F97\u56DE\u5408\u672B\u8131\u79BB", bases: [2035070] }],
  [20350710, { name: "\u884C\u52A8\u540E\u9A71\u6563\u7269\u653B\u62A4\u4E3B\u72AC\u9996\u9886", bases: [2035071] }],
  [20350720, { name: "\u884C\u52A8\u540E\u4EE4\u654C\u65B9\u6280\u80FD\u6539\u53D8", bases: [2035072] }],
  [20350740, { name: "\u89C4\u5219--\u653B\u51FB\u540E\uFF0C\u5BF9\u76EE\u6807\u9644\u52A05\u707C\u70E7", bases: [2035074] }],
  [20350750, { name: "\u89C4\u5219--\u91CA\u653E\u6280\u80FD\u540E\u83B7\u5F97\u672C\u56DE\u5408\u6280\u80FD+2\u80FD\u8017", bases: [2035075] }],
  [20350760, { name: "\u4F7F\u7528\u653B\u51FB\u6280\u80FD\u540E\u9A71\u6563\u5148\u624B+1", bases: [2035076] }],
  [20350761, { name: "\u4F7F\u7528\u653B\u51FB\u6280\u80FD\u540E\u9A71\u6563\u5148\u624B+1", bases: [2035076] }],
  [20350770, { name: "\u51B0\u96EA\u96D5\u523B", bases: [2035077] }],
  [20350790, { name: "\u6DF1\u5C42\u6C27\u5FAA\u73AF", bases: [2035079] }],
  [20350800, { name: "\u6700\u597D\u7684\u4F19\u4F34", bases: [2035080] }],
  [20370010, { name: "\u4E2D\u6BD2\u8D4B\u4E88\u6548\u7387+1", bases: [2037001] }],
  [20370020, { name: "\u52A0\u5927\u529F\u7387", bases: [2037002, 2037005] }],
  [20370030, { name: "\u866B\u8715", bases: [2037003] }],
  [20370040, { name: "\u52A0\u4E2A\u96EA\u7403", bases: [2037004] }],
  [20370050, { name: "\u52A0\u5927\u529F\u7387", bases: [2037005] }],
  [20370060, { name: "\u52A0\u901F\u65F6\u7A7A", bases: [2037006] }],
  [20370070, { name: "\u52A0\u901F\u65F6\u7A7A\u65B0", bases: [2037007] }],
  [20370080, { name: "\u89C4\u5219--\u80FD\u8017\u6539\u53D8\u6548\u679C\u5C42\u6570\u7FFB\u500D", bases: [2037008] }],
  [20370090, { name: "\u8363\u8A89", bases: [2037009] }],
  [20370100, { name: "\u8425\u517B\u6DB2\u6CE1", bases: [2037010] }],
  [20370110, { name: "\u53EF\u70E4\u6C6A", bases: [2037011] }],
  [20370120, { name: "\u89C4\u5219--\u8D4B\u4E88\u51BB\u7ED3\uFF0C\u989D\u5916+2", bases: [2037012] }],
  [20370130, { name: "\u503E\u8F67", bases: [2037013] }],
  [20370140, { name: "\u503E\u8F67", bases: [2037014] }],
  [20370150, { name: "\u89C4\u5219--\u9644\u52A0\u6548\u679C\u65F6\u5C42\u6570+1", bases: [2037015, 2037017] }],
  [20370160, { name: "\u89C4\u5219--\u9644\u52A0\u6548\u679C\u65F6\u5C42\u6570+50%", bases: [2037016, 2037018] }],
  [20380010, { name: "\u67D4\u8F6F", bases: [2038001] }],
  [20380020, { name: "\u4E3B\u7EBF\u5267\u60C5\u88AB\u52A8", bases: [2038002] }],
  [20380030, { name: "\u5316\u8327", bases: [2038003] }],
  [20380031, { name: "\u5316\u8327", bases: [2038009] }],
  [20380040, { name: "\u60AC\u4E00\u7EBF", bases: [2038004] }],
  [20380041, { name: "\u5267\u60C5\u7528", bases: [2038017] }],
  [20380042, { name: "\u89C4\u5219--\u514D\u6B7B1\u6B21", bases: [2038004] }],
  [20380043, { name: "\u6D4B\u8BD5--\u65E0\u9650\u514D\u6B7B", bases: [2038004] }],
  [20380050, { name: "\u5AC1\u7978", bases: [2038005] }],
  [20380060, { name: "\u5267\u60C5--\u81EA\u5DF1\u6B7B\u4EA1\uFF0C\u5439\u98DE\u961F\u53CB", bases: [2038006, 2038016] }],
  [20380070, { name: "\u5267\u60C5--\u53D7\u5230\u81F4\u547D\u4F24\u5BB3\u65E0\u654C+\u7729\u6655", bases: [2038007] }],
  [20380080, { name: "\u89C4\u5219--\u81EA\u5DF1\u6B7B\u4EA1\uFF0C\u6CBB\u7597\u961F\u53CB", bases: [2038008] }],
  [20380100, { name: "\u633A\u4F4F", bases: [2038010] }],
  [20380110, { name: "\u8840\u6C14", bases: [2038011] }],
  [20380120, { name: "\u7EDD\u5904\u9022\u751F", bases: [2038012] }],
  [20380130, { name: "\u9886\u5730\u8BD5\u70BC\u8BCD\u6761\u3010\u6ECB\u517B\u3011--\u88AB\u51FB\u8D25\u65F6\uFF0C\u4E3A\u654C\u65B9\u56DE\u590D2\u80FD\u91CF", bases: [2038013] }],
  [20380140, { name: "\u9886\u5730\u8BD5\u70BC\u8BCD\u6761\u3010\u540C\u5F52\u4E8E\u5C3D\u3011--\u88AB\u51FB\u8D25\u65F6\uFF0C\u4E3A\u654C\u65B9\u56DE\u590D20%\u6700\u5927\u751F\u547D\u503C", bases: [2038014] }],
  [20380150, { name: "\u575A\u5B9A", bases: [2038015] }],
  [20390010, { name: "\u8349\u5934\u9E2D", bases: [2039001] }],
  [20400010, { name: "\u672A\u6765\u53EF\u671F-\u68C0\u6D4B", bases: [2040001] }],
  [20400020, { name: "\u5730\u7CFB\u53CB\u5584", bases: [2040002] }],
  [20400030, { name: "\u8FF7\u8FF7\u773C1", bases: [2040003, 2040007] }],
  [20400040, { name: "\u7535\u52A8\u957F\u9888\u9E7F1", bases: [2040004, 2040008] }],
  [20400050, { name: "\u95F4\u6B47\u5F0F\u8BAD\u7EC3", bases: [2040005] }],
  [20400060, { name: "\u51B0\u94BB", bases: [2040006] }],
  [20400090, { name: "\u9ED1\u9B54\u6CD5\u81EA\u6740\u68C0\u6D4B\u5C42\u6570", bases: [2040009] }],
  [20400100, { name: "\u6BCF\u5C42\u51BB\u7ED3\uFF0C\u6280\u80FD\u80FD\u8017+1\u3002", bases: [2040010] }],
  [20400110, { name: "\u6D77\u8C61\u51B0\u5C4B", bases: [2040011] }],
  [20400120, { name: "\u654C\u4EBA\u6BCF\u6709\u4E00\u5C42\u661F\u9668\uFF0C\u6062\u590D30%\u751F\u547D", bases: [2040012] }],
  [20400130, { name: "\u6BCF\u6709\u4E00\u5C42\u840C\u5316\uFF0C\u83B7\u5F97\u6280\u80FD\u80FD\u8017-1", bases: [2040013] }],
  [20400140, { name: "\u654C\u4EBA\u6BCF\u6709\u4E00\u5C42\u661F\u9668\uFF0C\u80FD\u8017+1", bases: [2040014] }],
  [20400150, { name: "\u654C\u4EBA\u6BCF\u6709\u4E00\u5C42\u661F\u9668\uFF0C\u653B\u51FB\u964D\u4F4E10%", bases: [2040015] }],
  [20400160, { name: "\u654C\u4EBA\u6BCF\u6709\u4E00\u5C42\u4E2D\u6BD2\uFF0C\u9632\u5FA1\u63D0\u9AD810%", bases: [2040016] }],
  [20400170, { name: "\u654C\u4EBA\u6BCF\u6709\u4E00\u5C42\u4E2D\u6BD2\uFF0C\u9632\u5FA1\u63D0\u9AD820%", bases: [2040017] }],
  [20400180, { name: "\u4EC1\u5FC3", bases: [2040018, 2040019] }],
  [20400200, { name: "\u83B7\u5F97\u84C4\u529B\u65F6\uFF0C\u4F11\u606F\u53D8\u84C4\u529B", bases: [2040020] }],
  [20400210, { name: "\u83B7\u5F97\u84C4\u529B\u65F6\uFF0C\u80FD\u8017-5", bases: [2040021] }],
  [20400211, { name: "\u83B7\u5F97\u84C4\u529B\u65F6\uFF0C\u80FD\u8017-5\uFF08\u9996\u9886\uFF09", bases: [2040021] }],
  [20400220, { name: "\u6807\u8BB0\uFF0C\u79FB\u4EA4\u589E\u76CA", bases: [2040022, 2040023] }],
  [20400230, { name: "\u6807\u8BB0\uFF0C\u79FB\u4EA4\u5370\u8BB0", bases: [2040023] }],
  [20400250, { name: "\u517B\u5206\u6C72\u53D6", bases: [2040025] }],
  [20400260, { name: "\u5947\u601D\u5999\u60F3", bases: [2040026] }],
  [20400270, { name: "\u6BCF\u5C42\u661F\u9668\u9A71\u6563\u4E00\u534A\u661F\u9668", bases: [2040027] }],
  [20400280, { name: "\u6BCF\u5C42\u661F\u9668\u9A71\u6563\u4E00\u534A\u661F\u9668", bases: [2040028] }],
  [20400290, { name: "\u83B7\u5F9799\u80FD\u91CF", bases: [2040029] }],
  [20400300, { name: "\u88AB\u6253\u65AD\u65F6\uFF0C\u9A71\u6563\u79EF\u84C4", bases: [2040030] }],
  [20400310, { name: "\u6297\u6027\u76AE\u80A4", bases: [2040032] }],
  [20400320, { name: "\u6297\u6027\u76AE\u80A4", bases: [2040032] }],
  [20400330, { name: "\u68C0\u6D4B\u871C\u679C\u7075\u6807\u8BB0", bases: [2040033] }],
  [20400340, { name: "\u52A0\u7269\u9632\u65F6\u52A0\u7269\u653B", bases: [2040034] }],
  [20400350, { name: "\u52A0\u9B54\u9632\u65F6\u52A0\u9B54\u653B", bases: [2040035] }],
  [20400360, { name: "\u83B7\u5F97\u840C\u5316\u65F6\uFF0C\u8D4B\u4E88\u7684\u707C\u70E7+3", bases: [2040036] }],
  [20400380, { name: "\u51FB\u9F13\u4F20\u82B1", bases: [2040038] }],
  [20400390, { name: "\u6708\u5149\u5408\u594F", bases: [2040039, 2040040] }],
  [20400410, { name: "\u6708\u7259\u96EA\u718A\u98D8\u5B57\u7528", bases: [2040041] }],
  [20400420, { name: "\u5929\u5149", bases: [2040042, 2040043, 2040044, 2040045, 2040046, 2040047] }],
  [20400690, { name: "\u9F99\u5A01", bases: [2040069] }],
  [20410010, { name: "\u751F\u547D\u4F4E\u4E8E50%\u65F6\uFF0C\u83B7\u5F9750%\u7269\u7406\u653B\u51FB\u5F3A\u5316", bases: [2041001] }],
  [20410020, { name: "\u65CF\u7FA4\u5B88\u62A4", bases: [2041002] }],
  [20410030, { name: "\u517B\u5206\u6C72\u53D6", bases: [2041003] }],
  [20410050, { name: "\u5165\u68A6", bases: [2041005] }],
  [20410060, { name: "\u5669\u68A6", bases: [2041006] }],
  [20410070, { name: "\u68A6\u9B47", bases: [2041007] }],
  [20410080, { name: "\u4E34\u754C\u9632\u5FA1", bases: [2041008] }],
  [20420010, { name: "\u795E\u7FBD", bases: [2042001] }],
  [20420011, { name: "\u8840\u8109\u7206\u53D1", bases: [2042001] }],
  [20420020, { name: "\u7ED2\u7ED2", bases: [2042002] }],
  [20420030, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u514B\u5236\u62B5\u6297\u7FFB\u500D", bases: [2042003] }],
  [20420040, { name: "\u62B5\u6297\u4F24\u5BB3\u964D\u4F4E", bases: [2042004] }],
  [20420060, { name: "\u89C4\u5219--\u53D7\u5230\u7684\u62B5\u6297\u4F24\u5BB3\u964D\u4F4E30%", bases: [2042006] }],
  [20420080, { name: "\u514B\u5236\u4F24\u5BB3\u7FFB\u500D", bases: [2042008] }],
  [20420090, { name: "\u62B5\u6297\u6548\u679C\u7FFB\u500D", bases: [2042009] }],
  [20420091, { name: "npc\u6311\u6218-\u5C5E\u6027\u514B\u5236\u65F6\u9020\u6210\u4F24\u5BB3\u989D\u5916\u7FFB\u500D", bases: [2042008] }],
  [20420100, { name: "s2\u8D5B\u5B63\u5929\u8D4B---\u65E0\u89C6\u654C\u4EBA\u7684\u7CFB\u522B\u62B5\u6297", bases: [2042010] }],
  [20420130, { name: "\u89C4\u5219--\u514B\u5236\u548C\u62B5\u6297\u6548\u679C+50%", bases: [2042013] }],
  [20420140, { name: "\u89C4\u5219--\u514B\u5236\u548C\u62B5\u6297\u6548\u679C+150%", bases: [2042014] }],
  [20430010, { name: "\u5FEB\u542F\u52A8", bases: [2043001] }],
  [20430011, { name: "\u5FEB\u901F\u542F\u52A8", bases: [2043001] }],
  [20430020, { name: "\u534E\u8D35\u5929\u9E45", bases: [2043002] }],
  [20430030, { name: "\u51E1\u9E70", bases: [2043003] }],
  [20430040, { name: "\u5148\u624B\u653B\u51FB\u65F6\uFF0C\u989D\u5916\u5438\u884050%", bases: [2043004] }],
  [20430050, { name: "\u6025\u6027\u5B50", bases: [2043005] }],
  [20430060, { name: "\u5148\u673A\u8679\u5438", bases: [2043004] }],
  [20430070, { name: "\u7FFC\u9B54\u6CD5", bases: [2043007] }],
  [20450010, { name: "\u8FDE\u51FB", bases: [2045001] }],
  [20450020, { name: "\u8FDE\u51FB\u6B21\u6570+1", bases: [2045002] }],
  [20450030, { name: "\u66B4\u98CE\u773C", bases: [2045003] }],
  [20450031, { name: "\u8FDE\u51FB\u6B21\u6570\u7FFB\u500D", bases: [2045003] }],
  [20450040, { name: "\u8D85\u5BFC", bases: [2045004] }],
  [20450050, { name: "\u8FDE\u51FB", bases: [2045005] }],
  [20450051, { name: "\u4E58\u98CE\u8FDE\u51FB", bases: [2045005] }],
  [20450052, { name: "\u5494\u5494\u51B2\u523A", bases: [2045005] }],
  [20450053, { name: "\u89C4\u5219--\u8FDE\u51FB\u6B21\u6570+1", bases: [2045005] }],
  [20450054, { name: "\u5AC1\u7978", bases: [2045005] }],
  [20450060, { name: "\u65CB\u53F6\u866B", bases: [2045006] }],
  [20450070, { name: "\u866B\u54AC\u866B\u9E23\u6280\u80FD\uFF0C\u8FDE\u51FB\u6B21\u6570+1", bases: [2045007] }],
  [20450080, { name: "\u843D\u4E95\u4E0B\u77F3", bases: [2045008] }],
  [20450090, { name: "\u8FDE\u51FB", bases: [2045009] }],
  [20450100, { name: "\u8FDE\u51FB\u6570\u56FA\u5B9A\u4E3A3", bases: [2045010] }],
  [20450110, { name: "\u7279\u5B9A\u6280\u80FD\u8FDE\u51FB+2", bases: [2045011] }],
  [20450120, { name: "\u7279\u5B9A\u6280\u80FD\u8FDE\u51FB+2", bases: [2045012] }],
  [20450130, { name: "\u89C4\u5219--\u8FDE\u51FB\u6B21\u6570+2", bases: [2045013] }],
  [20450140, { name: "\u89C4\u5219--\u8FDE\u51FB\u6570\u56FA\u5B9A\u4E3A3", bases: [2045014] }],
  [20450150, { name: "\u5B62\u5B50\u7206\u6563\u8FDE\u51FB\u6570+1", bases: [2045015] }],
  [20450160, { name: "\u805A\u76D0\u8FDE\u51FB\u6570+1", bases: [2045016] }],
  [20460010, { name: "\u95EA\u7535\u8131\u79BB", bases: [2046001] }],
  [20460020, { name: "\u51FB\u6740\u83B7\u5F976\u80FD\u91CF", bases: [2046002] }],
  [20460030, { name: "\u65A9\u65AD--\u6062\u590D\u6EE1\u8840", bases: [2046003] }],
  [20460040, { name: "\u6076\u9B54\u7684\u665A\u5BB4", bases: [2046004] }],
  [20460050, { name: "\u75BE\u884C", bases: [2046005] }],
  [20460060, { name: "\u89C1\u9762\u793C", bases: [2046006] }],
  [20460070, { name: "\u80FD\u91CF\u8679\u5438", bases: [2046007] }],
  [20460080, { name: "\u8DF5\u8E0F", bases: [2046008] }],
  [20460090, { name: "\u4F20\u67D3\u75C5", bases: [2046009] }],
  [20460091, { name: "\u4FB5\u8680", bases: [2046009] }],
  [20460100, { name: "\u51FB\u8D25\u654C\u4EBA\u540E\uFF0C\u968F\u673A\u589E\u5F3A5\u6B21", bases: [2046010] }],
  [20460110, { name: "\u5267\u6BD2\u72FC\u86DB", bases: [2046011] }],
  [20460120, { name: "\u84B8\u6C7D\u81A8\u80C0", bases: [2046012] }],
  [20460130, { name: "\u51FB\u8D25\u654C\u4EBA\u540E\uFF0C\u56DE\u590D\u81EA\u8EAB\u6240\u6709\u80FD\u91CF\u3002", bases: [2046013] }],
  [20460140, { name: "\u4ED8\u7ED9\u6076\u9B54\u7684\u8D4E\u4EF7", bases: [2046014] }],
  [20460150, { name: "\u51FB\u8D25\u654C\u4EBA\u540E\uFF0C\u63D0\u9AD8\u9B54\u653B", bases: [2046015] }],
  [20460160, { name: "\u51FB\u8D25\u654C\u4EBA\u540E\uFF0C\u8FDE\u51FB+2", bases: [2046016] }],
  [20460170, { name: "\u89C4\u5219--\u51FB\u8D25\u654C\u4EBA\u540E\u56DE\u590D30%\u751F\u547D", bases: [2046017] }],
  [20460180, { name: "\u89C4\u5219--\u51FB\u8D25\u654C\u4EBA\u540E\u56DE\u590D15%\u751F\u547D", bases: [2046018] }],
  [20460190, { name: "\u51FB\u6740\u56DE\u8840\u56DE\u80FD", bases: [2046019] }],
  [20460200, { name: "\u529B\u91CF\u6C72\u53D6", bases: [2046020] }],
  [20460210, { name: "\u89C4\u5219-\u4EFB\u610F\u4E00\u65B9\u7CBE\u7075\u6B7B\u4EA1\u65F6\uFF0C\u83B7\u5F971\u5C42\u6E7F\u6DA6\u5370\u8BB0", bases: [2046021, 2073022] }],
  [20460240, { name: "\u51FB\u6740\u83B7\u5F97\u5A01\u529B\u7FFB\u500D", bases: [2046024] }],
  [20480010, { name: "\u5439\u98DE\u654C\u4EBA", bases: [2048001] }],
  [20480011, { name: "\u5267\u60C5--\u5439\u98DE", bases: [2048001] }],
  [20480012, { name: "\u5439\u98DE\u654C\u4EBA", bases: [2048001] }],
  [20480020, { name: "\u6C34\u9690", bases: [2048002] }],
  [20480030, { name: "\u79FB\u82B1\u63A5\u6728", bases: [2048003] }],
  [20480031, { name: "\u8131\u79BB", bases: [2048003] }],
  [20480032, { name: "\u9AD8\u6E29\u56DE\u706B", bases: [2048003] }],
  [20480033, { name: "\u6280\u80FD\u68C0\u6D4B\u5DE5\u5177\u8131\u79BB", bases: [2048003] }],
  [20480034, { name: "\u98CE\u9690", bases: [2048003] }],
  [20480040, { name: "\u8715\u58F3", bases: [2048004] }],
  [20480041, { name: "\u7FBD\u5203", bases: [2048004] }],
  [20480050, { name: "\u5E94\u5BF9\u8715\u58F3", bases: [2048005] }],
  [20480060, { name: "\u6076\u9B54\u4F4E\u8BED", bases: [2048006] }],
  [20480070, { name: "\u9041\u5730", bases: [2048007] }],
  [20480071, { name: "\u9632\u8FC7\u8F7D\u4FDD\u62A4", bases: [2048007] }],
  [20480072, { name: "\u8B66\u60D5", bases: [2048007] }],
  [20480073, { name: "\u9041\u5730", bases: [2048007] }],
  [20480074, { name: "\u54E8\u5175", bases: [2048007] }],
  [20480080, { name: "\u661F\u5730\u5584\u826F", bases: [2048008] }],
  [20480090, { name: "\u9996\u9886\u6218\u7528\u9003\u8DD1", bases: [2048001] }],
  [20480091, { name: "\u9996\u9886\u6218\u7528\u6C34\u9690", bases: [2048001] }],
  [20480092, { name: "\u9996\u9886\u6218\u7528\u9041\u5730", bases: [2048001] }],
  [20480093, { name: "\u9996\u9886\u6218\u7528\u5439\u98DE\uFF08\u81EA\u5DF1\uFF09", bases: [2048001] }],
  [20480094, { name: "\u9996\u9886\u6218\u7528\u5439\u98DE\uFF08\u654C\u4EBA\uFF09", bases: [2001082] }],
  [20480095, { name: "\u5FEB\u901F\u6298\u8FD4", bases: [2048009] }],
  [20480096, { name: "\u8FDC\u7A0B\u8BBF\u95EE", bases: [2048009] }],
  [20480097, { name: "\u5F3A\u5236\u91CD\u542F", bases: [2048009] }],
  [20480098, { name: "\u96C6\u4E2D", bases: [2048009] }],
  [20480099, { name: "\u79BB\u573A", bases: [2048009] }],
  [20480100, { name: "\u75355", bases: [2048010] }],
  [20480101, { name: "\u95EA\u51FB\u6298\u8FD4", bases: [2048010] }],
  [20480110, { name: "\u5077\u61D2", bases: [2048011] }],
  [20480111, { name: "\u51FB\u9F13\u4F20\u82B1", bases: [2048011] }],
  [20480120, { name: "\u5E94\u5BF9\u8715\u58F3", bases: [2048005] }],
  [20480130, { name: "\u661F\u5730\u5584\u826F", bases: [2048012] }],
  [20480140, { name: "\u6280\u80FD\u68C0\u6D4B\u5DE5\u5177\u8FD4\u573A", bases: [2048009] }],
  [20490010, { name: "\u9510\u5229\u5370\u8BB0", bases: [2049001] }],
  [20490020, { name: "\u964D\u7075\u5370\u8BB0", bases: [2049002] }],
  [20490021, { name: "\u964D\u7075\u5370\u8BB0", bases: [2049002] }],
  [20490023, { name: "\u505A\u5669\u68A6", bases: [2049029, 2049028] }],
  [20490030, { name: "\u68D8\u523A\u5370\u8BB0", bases: [2049001] }],
  [20490031, { name: "\u68D8\u523A\u5370\u8BB0", bases: [2049001] }],
  [20490040, { name: "\u5165\u573A\u56DE\u590D10\u80FD\u91CF", bases: [2049003] }],
  [20490041, { name: "\u89C4\u5219--\u5165\u573A\u56DE\u590D10\u80FD\u91CF", bases: [2049004] }],
  [20490050, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u5165\u573A\u53D8\u5316\u6280\u80FD", bases: [2049005] }],
  [20490060, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8--\u5165\u573A\u83B7\u5F97\u65E0\u6CD5\u79BB\u5F00\u6218\u573A", bases: [2049006] }],
  [20490070, { name: "\u6B66\u7CFB\u7CBE\u7075\u5165\u573A\u901F\u5EA6+", bases: [2049007, 2049024] }],
  [20490080, { name: "\u6B66\u7CFB\u7CBE\u7075\u5165\u573A\u653B\u51FB+", bases: [2049008, 2049025] }],
  [20490090, { name: "\u6B66\u7CFB\u7CBE\u7075\u5165\u573A\u9632\u5FA1+", bases: [2049009, 2049026] }],
  [20490100, { name: "\u5165\u573A\u51CF10\u80FD\u91CF\u5370\u8BB0", bases: [2049010] }],
  [20490110, { name: "\u5165\u573A\u4E2D\u6BD2", bases: [2049030] }],
  [20490120, { name: "\u89C4\u5219--\u5165\u573A\u83B7\u5F971\u6B21\u514D\u6B7B", bases: [2049012] }],
  [20490130, { name: "\u89C4\u5219--\u5165\u573A\u83B7\u5F971\u6B21\u6B7B\u4EA1\u56DE\u8840", bases: [2049013] }],
  [20490140, { name: "\u89C4\u5219--\u5165\u573A\u83B7\u5F97\u9632\u5FA1\u52A0\u6210", bases: [2049014] }],
  [20490150, { name: "\u5962\u4F88", bases: [2049015] }],
  [20490160, { name: "\u6C34\u624B", bases: [2049016] }],
  [20490170, { name: "\u673A\u68B0", bases: [2049017] }],
  [20490180, { name: "\u91CD\u89C6\u901F\u5EA6\u52A0\u653B\u51FB", bases: [2049018] }],
  [20490190, { name: "\u91CD\u89C6\u56DE\u590D\u52A0\u9632\u5FA1", bases: [2049019] }],
  [20490200, { name: "\u91CD\u89C6\u653B\u51FB\u52A0\u901F\u5EA6", bases: [2049020] }],
  [20490210, { name: "\u91CD\u89C6\u5E73\u8861\u52A0\u5168\u90E8", bases: [2049021] }],
  [20490220, { name: "npc\u6311\u6218-\u5165\u573A\u65F6\u6BCF\u67091\u4E2A\u5355\u4F4D\u6B7B\u4EA1\uFF0C\u83B7\u5F9720%\u5168\u5C5E\u6027", bases: [2049022, 2049031] }],
  [20490230, { name: "\u5165\u573A\u83B7\u5F97\u8FC7\u8F7D", bases: [2049023] }],
  [20490320, { name: "\u5165\u573A\u83B7\u5F97\u5148\u624B+1", bases: [2049032] }],
  [20490340, { name: "B1\u6700\u7EC8\u6218--\u5165\u573A\u6E05\u9664\u9AA8\u9F99\u590D\u6D3B", bases: [2049034, 2017269, 2019041] }],
  [20500010, { name: "\u7761\u7720", bases: [2050001, 2033001] }],
  [20500011, { name: "\u7761\u7720", bases: [2050001, 2033001] }],
  [20500030, { name: "\u57CB\u5730", bases: [2050003, 2001048, 2001049] }],
  [20500040, { name: "\u9690\u85CF", bases: [2050004] }],
  [20500050, { name: "\u9690\u85CF", bases: [2050005, 2001048, 2001049] }],
  [20500060, { name: "\u7729\u6655", bases: [2050006, 2017019] }],
  [20500070, { name: "\u8B66\u60D5", bases: [2050007] }],
  [20500080, { name: "\u51C6\u5907\u9003\u8D70", bases: [2050008] }],
  [20500090, { name: "\u51C6\u5907\u9003\u8D70", bases: [2050009] }],
  [20500100, { name: "\u5BB3\u6015", bases: [2050010] }],
  [20500110, { name: "\u95EA\u7535\u6B65\u5439\u98DE\u81EA\u5DF1", bases: [2050011] }],
  [20500120, { name: "\u6F5C\u6C34\u5439\u98DE\u81EA\u5DF1", bases: [2050012] }],
  [20500130, { name: "\u7729\u6655", bases: [2050006, 2017060, 2006003] }],
  [20500140, { name: "\u7729\u6655", bases: [2050006, 2017061, 2006003] }],
  [20500150, { name: "\u5F3A\u529B\u7729\u6655", bases: [2050006, 2017062, 2006003] }],
  [20500160, { name: "\u5F3A\u529B\u7729\u6655", bases: [2050006, 2017063, 2006003] }],
  [20500170, { name: "\u8F7B\u4F24", bases: [2001003, 2001004, 2001007, 2001008, 2001009] }],
  [20500180, { name: "\u53D7\u4F24", bases: [2001003, 2001004, 2001007, 2001008, 2001009] }],
  [20500190, { name: "\u865A\u5F31", bases: [2001003, 2001004, 2001007, 2001008, 2001009] }],
  [20500200, { name: "\u57CB\u5730", bases: [2050003, 2001048, 2001049] }],
  [20510010, { name: "\u51B7\u51B7\u68A6", bases: [2051001, 2051001] }],
  [20510011, { name: "\u51B7\u51B7\u68A6\u5BF9\u65B9", bases: [2051001] }],
  [20510020, { name: "\u96EA\u8C46\u4E01", bases: [2051002] }],
  [20510030, { name: "\u51B0\u51B7\u677F\u51F3", bases: [2051003] }],
  [20510040, { name: "\u5C0F\u5E7D\u7075\u8138", bases: [2051004] }],
  [20510050, { name: "\u5267\u60C5\u88AB\u52A8--\u654C\u4EBA\u91CA\u653E\u5171\u9E23\u9B54\u6CD5\u7834\u9632", bases: [2051005, 2051005] }],
  [20520010, { name: "\u9041\u5730\u9F20", bases: [2052001] }],
  [20520020, { name: "\u9B45\u773C\u72C2\u866B", bases: [2052002, 2052002] }],
  [20520040, { name: "\u80FD\u91CF\u4E3A0\u65F6\uFF0C\u6362\u4E0A\u5C0F\u76AE\u7403", bases: [2052004] }],
  [20520050, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052005] }],
  [20520060, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052006] }],
  [20520070, { name: "\u80FD\u91CF\u5145\u76C8", bases: [2052007] }],
  [20520080, { name: "\u80FD\u91CF\u4E3A0\u65F6\uFF0C\u6362\u4E0A\u7C89\u661F\u661F", bases: [2052008] }],
  [20520090, { name: "\u80FD\u91CF\u4E3A0\u65F6\uFF0C\u8131\u79BB", bases: [2052009] }],
  [20520100, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052010] }],
  [20520110, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052011] }],
  [20520120, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052012] }],
  [20520130, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052013] }],
  [20520140, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052014] }],
  [20520150, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052015] }],
  [20520160, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052016] }],
  [20520170, { name: "\u80FD\u91CF\u4E3A10\u65F6\uFF0C\u83B7\u5F97\u9632\u5FA1buff", bases: [2052017] }],
  [20530010, { name: "\u84B2\u516C\u82F1\u5A03\u5A03", bases: [2053001] }],
  [20530020, { name: "\u9E2D\u5409\u5409", bases: [2053002] }],
  [20530021, { name: "\u9E2D\u5409\u5409\uFF08\u9996\u9886\uFF09", bases: [2053002] }],
  [20530030, { name: "\u80C6\u5C0F\u9CD7\u9C7C", bases: [2053003] }],
  [20530040, { name: "\u6D78\u6DA6", bases: [2053004] }],
  [20530050, { name: "\u6BD2\u817A", bases: [2064082] }],
  [20530060, { name: "\u81EA\u7136\u4E4B\u6012", bases: [2053006] }],
  [20530070, { name: "\u9F99\u566C\u5370\u8BB0", bases: [2064083] }],
  [20530071, { name: "\u9F99\u566C\u5370\u8BB0", bases: [2064083] }],
  [20530080, { name: "\u9F13\u6C14", bases: [2064084] }],
  [20530090, { name: "\u4E09\u9F13\u4F5C\u6C14", bases: [2064085] }],
  [20530100, { name: "\u89C4\u5219--\u4F4E\u4E8E4\u80FD\u8017\u7684\u6280\u80FD\uFF0C\u5A01\u529B+30%", bases: [2053010] }],
  [20530110, { name: "\u89C4\u5219--\u80FD\u8017\u5927\u4E8E2\u7684\u6280\u80FD\uFF0C\u5A01\u529B+20%", bases: [2053011] }],
  [20530120, { name: "\u89C4\u5219--\u80FD\u8017\u5927\u4E8E2\u7684\u6280\u80FD\uFF0C\u5A01\u529B+50%", bases: [2053012] }],
  [20530130, { name: "0\u80FD\u8017\u6280\u80FD\u5A01\u529B\u63D0\u534730%", bases: [2053013] }],
  [20540010, { name: "\u5438\u8840", bases: [2054001] }],
  [20540011, { name: "\u5AC1\u7978", bases: [2054001, 2054001, 2054001] }],
  [20540020, { name: "\u5438\u8840", bases: [2054002] }],
  [20540021, { name: "\u5438\u8840", bases: [2054002] }],
  [20540030, { name: "\u6E34\u6C42", bases: [2054003] }],
  [20550010, { name: "\u5077\u5E08", bases: [2055001] }],
  [20550020, { name: "\u4E00\u822C\u7CFB\u6280\u80FD\uFF0C\u989D\u5916\u83B7\u5F97\u5730\u7CFB", bases: [2055002] }],
  [20550030, { name: "\u62B9\u9664\u7CFB\u522B", bases: [2055003] }],
  [20560010, { name: "\u53D8\u4E3A\u654C\u4EBA\u672C\u56DE\u5408\u91CA\u653E\u6280\u80FD", bases: [2056001] }],
  [20560020, { name: "\u6240\u6709\u6280\u80FD\u53D8\u4E3A\u654C\u4EBA\u6280\u80FD", bases: [2056002] }],
  [20560030, { name: "\u968F\u673A\u4E00\u4E2A\u6280\u80FD\u6280\u80FD\u53D8\u6210\u3010\u5947\u602A\u7684\u79CD\u5B50\u5F39\u3011", bases: [2056003] }],
  [20560040, { name: "\u6280\u80FD\u53D8\u6210\u84C4\u529B", bases: [2056004] }],
  [20560050, { name: "\u661F\u5730\u5584\u826F", bases: [2056005] }],
  [20560060, { name: "\u6BCF\u4E2A\u6280\u80FD\u4F7F\u7528\u540E\uFF0C\u4E0B\u56DE\u5408\u4F1A\u53D8\u6210\u80FD\u8017\u76F8\u540C\u7684\u5176\u4ED6\u6280\u80FD", bases: [2056006] }],
  [20560070, { name: "\u968F\u673A\u4E00\u4E2A\u6280\u80FD\u6280\u80FD\u53D8\u6210\u3010\u5947\u602A\u7684\u79CD\u5B50\u5F39\u3011", bases: [2056007] }],
  [20560080, { name: "\u968F\u673A\u4E00\u4E2A\u6280\u80FD\u6280\u80FD\u53D8\u6210\u3010\u5947\u602A\u7684\u79CD\u5B50\u5F39\u3011", bases: [2056008] }],
  [20560090, { name: "\u968F\u673A\u4E00\u4E2A\u6280\u80FD\u6280\u80FD\u53D8\u6210\u3010\u5947\u602A\u7684\u79CD\u5B50\u5F39\u3011", bases: [2056009] }],
  [20560100, { name: "\u72ED\u4E49\u7F6E\u6362", bases: [2056010] }],
  [20560110, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8\u2014\u2014\u968F\u673A\u53D8\u6362\u6280\u80FD", bases: [2056011] }],
  [20560120, { name: "\u5171\u9E23\u9B54\u6CD5-\u9ED1\u9B54\u6CD5\uFF08\u65B0\uFF09", bases: [2056012] }],
  [20560130, { name: "\u5370\u8BB0\u53D8\u4E3A\u65B0\u5370\u8BB0", bases: [2056013, 2056014, 2056015, 2056016, 2056017, 2056018, 2056019, 2056020, 2056021, 2056022, 2056023, 2056024, 2056025, 2056026, 2056027, 2056028, 2056029, 2056030, 2056031, 2056032] }],
  [20560131, { name: "\u9EA6\u514B\u8FBE\u514B\u7684\u5669\u68A61", bases: [2900001] }],
  [20560132, { name: "\u9EA6\u514B\u8FBE\u514B\u7684\u5669\u68A62", bases: [2900002] }],
  [20560133, { name: "\u9EA6\u514B\u8FBE\u514B\u7684\u5669\u68A63", bases: [2900003] }],
  [20560134, { name: "\u9EA6\u514B\u8FBE\u514B\u7684\u5669\u68A64", bases: [2900004] }],
  [20560135, { name: "\u6CD5\u745E\u838E\u838E\u7684\u5669\u68A61", bases: [2900005] }],
  [20560136, { name: "\u6CD5\u745E\u838E\u838E\u7684\u5669\u68A62", bases: [2900006] }],
  [20560137, { name: "\u6CD5\u745E\u838E\u838E\u7684\u5669\u68A63", bases: [2900007] }],
  [20560138, { name: "\u6CD5\u745E\u838E\u838E\u7684\u5669\u68A64", bases: [2900008] }],
  [20560139, { name: "\u86F0\u86F0\u7684\u5669\u68A61", bases: [2900009] }],
  [20560140, { name: "\u86F0\u86F0\u7684\u5669\u68A62", bases: [2900010] }],
  [20560141, { name: "\u86F0\u86F0\u7684\u5669\u68A63", bases: [2900011] }],
  [20560142, { name: "\u86F0\u86F0\u7684\u5669\u68A64", bases: [2900012] }],
  [20560143, { name: "\u9505\u76D4\u7684\u5669\u68A61", bases: [2900013] }],
  [20560144, { name: "\u9505\u76D4\u7684\u5669\u68A62", bases: [2900014] }],
  [20560145, { name: "\u9505\u76D4\u7684\u5669\u68A63", bases: [2900015] }],
  [20560146, { name: "\u9505\u76D4\u7684\u5669\u68A64", bases: [2900016] }],
  [20560147, { name: "\u8299\u62C9\u6C83\u7684\u5669\u68A61", bases: [2900017] }],
  [20560148, { name: "\u8299\u62C9\u6C83\u7684\u5669\u68A62", bases: [2900018] }],
  [20560149, { name: "\u8299\u62C9\u6C83\u7684\u5669\u68A63", bases: [2900019] }],
  [20560150, { name: "\u8299\u62C9\u6C83\u7684\u5669\u68A64", bases: [2900020] }],
  [20560151, { name: "\u5FAE\u98CE\u7684\u5669\u68A61", bases: [2900021] }],
  [20560152, { name: "\u5FAE\u98CE\u7684\u5669\u68A62", bases: [2900022] }],
  [20560153, { name: "\u5FAE\u98CE\u7684\u5669\u68A63", bases: [2900023] }],
  [20560154, { name: "\u5FAE\u98CE\u7684\u5669\u68A64", bases: [2900024] }],
  [20560155, { name: "\u72C2\u98CE\u7684\u5669\u68A61", bases: [2900025] }],
  [20560156, { name: "\u72C2\u98CE\u7684\u5669\u68A62", bases: [2900026] }],
  [20560157, { name: "\u72C2\u98CE\u7684\u5669\u68A63", bases: [2900027] }],
  [20560158, { name: "\u72C2\u98CE\u7684\u5669\u68A64", bases: [2900028] }],
  [20560159, { name: "\u9F99\u5377\u98CE\u7684\u5669\u68A61", bases: [2900029] }],
  [20560160, { name: "\u9F99\u5377\u98CE\u7684\u5669\u68A62", bases: [2900030] }],
  [20560161, { name: "\u9F99\u5377\u98CE\u7684\u5669\u68A63", bases: [2900031] }],
  [20560162, { name: "\u9F99\u5377\u98CE\u7684\u5669\u68A64", bases: [2900032] }],
  [20560163, { name: "\u5C0F\u77F3\u5934\u7684\u5669\u68A61", bases: [2900033] }],
  [20560164, { name: "\u5C0F\u77F3\u5934\u7684\u5669\u68A62", bases: [2900034] }],
  [20560165, { name: "\u5C0F\u77F3\u5934\u7684\u5669\u68A63", bases: [2900035] }],
  [20560166, { name: "\u5C0F\u77F3\u5934\u7684\u5669\u68A64", bases: [2900036] }],
  [20560167, { name: "\u845B\u6717\u53F0\u7684\u5669\u68A61", bases: [2900037] }],
  [20560168, { name: "\u845B\u6717\u53F0\u7684\u5669\u68A62", bases: [2900038] }],
  [20560169, { name: "\u845B\u6717\u53F0\u7684\u5669\u68A63", bases: [2900039] }],
  [20560170, { name: "\u845B\u6717\u53F0\u7684\u5669\u68A64", bases: [2900040] }],
  [20560171, { name: "\u8001\u5927\u7684\u5669\u68A61", bases: [2900041] }],
  [20560172, { name: "\u8001\u5927\u7684\u5669\u68A62", bases: [2900042] }],
  [20560173, { name: "\u8001\u5927\u7684\u5669\u68A63", bases: [2900043] }],
  [20560174, { name: "\u8001\u5927\u7684\u5669\u68A64", bases: [2900044] }],
  [20560175, { name: "\u4F0A\u91CC\u65AF\u7684\u5669\u68A61", bases: [2900045] }],
  [20560176, { name: "\u4F0A\u91CC\u65AF\u7684\u5669\u68A62", bases: [2900046] }],
  [20560177, { name: "\u4F0A\u91CC\u65AF\u7684\u5669\u68A63", bases: [2900047] }],
  [20560178, { name: "\u4F0A\u91CC\u65AF\u7684\u5669\u68A64", bases: [2900048] }],
  [20560350, { name: "\u8BE1\u8BA1\u591A\u7AEF", bases: [2056035] }],
  [20560360, { name: "\u6069\u4F50\u7684\u53D8\u6280\u80FD", bases: [2056036, 2056037, 2056038, 2056039] }],
  [20560400, { name: "\u53D8\u5316\u6280\u80FD", bases: [2056040] }],
  [20560410, { name: "\u8BB0\u5FC6\u75D5\u8FF9", bases: [2056041, 2011053] }],
  [20560420, { name: "\u5FF5\u5934\u6D8C\u73B0", bases: [2056042, 2011053] }],
  [20560430, { name: "\u987A\u6444\u6291\u5236", bases: [2056043, 2011053] }],
  [20560440, { name: "\u7A81\u89E6\u5931\u6D3B", bases: [2056044, 2011053] }],
  [20560500, { name: "\u53D8\u6210\u540C\u7CFB\u6280\u80FD", bases: [2056050] }],
  [20560600, { name: "\u53D8\u6210\u4E0D\u540C\u7CFB\u6280\u80FD", bases: [2056060] }],
  [20560700, { name: "\u89C4\u5219--\u53D8\u6210\u5BF9\u65B9\u9635\u5BB9\u7684\u968F\u673A\u6280\u80FD", bases: [2056070] }],
  [20570010, { name: "\u96C6\u4E2D", bases: [2057001] }],
  [20570011, { name: "\u516D\u6B21\u56DE\u8DEF", bases: [2057001] }],
  [20580010, { name: "\u51BB\u7ED3", bases: [2058001] }],
  [20600010, { name: "\u89C4\u5219--\u88AB\u5E94\u5BF9\u65F6\uFF0C\u9632\u5FA1\u964D\u4F4E", bases: [2060001] }],
  [20620010, { name: "CD", bases: [2062001] }],
  [20620020, { name: "\u654C\u4EBACD+2", bases: [2062004] }],
  [20620030, { name: "CD", bases: [2062003] }],
  [20620031, { name: "\u5C0F\u6002\u732B", bases: [2062002] }],
  [20620032, { name: "CD", bases: [2062002] }],
  [20620050, { name: "pvpCECD-1", bases: [2062005] }],
  [20630010, { name: "\u51B0\u94BB", bases: [2063001] }],
  [20630020, { name: "\u53CC\u9762\u9F13", bases: [2063002] }],
  [20630030, { name: "\u840C8", bases: [2063003] }],
  [20630040, { name: "\u6BCF\u5C42\u5370\u8BB0\u8D4B\u4E88\u4E00\u5C42\u661F\u9668", bases: [2063004] }],
  [20630050, { name: "\u6BCF\u5C42\u5370\u8BB0\u8D4B\u4E88\u4E00\u5C42\u661F\u9668\u65B0", bases: [2063005] }],
  [20630060, { name: "\u5267\u60C5--\u68C0\u6D4B\u6709\u7814\u78E8\u6807\u8BB0\uFF0C\u8D4B\u4E88\u52A0\u6C34\u6807\u8BB0", bases: [2063006] }],
  [20630070, { name: "\u5267\u60C5--\u68C0\u6D4B\u6709\u52A0\u6C34\u6807\u8BB0\uFF0C\u8D4B\u4E88\u52A0\u70ED\u6807\u8BB0", bases: [2063007] }],
  [20630080, { name: "\u53D8\u5F62\u6D3B\u753B", bases: [2063008] }],
  [20630090, { name: "\u6591\u67AD", bases: [2063009] }],
  [20630100, { name: "\u89C2\u661F", bases: [2063010, 2063011] }],
  [20630110, { name: "\u89C2\u661F", bases: [2063011] }],
  [20630120, { name: "\u7A83\u5149\u868A", bases: [2063012] }],
  [20630130, { name: "\u5760\u661F", bases: [2063013] }],
  [20630140, { name: "\u5760\u661F", bases: [2063014] }],
  [20630160, { name: "\u75BE\u5149\u5343\u517D", bases: [2063016] }],
  [20630170, { name: "\u753B\u95F4\u6CD5\u5E08\u624B", bases: [2063017] }],
  [20630180, { name: "\u7ED2\u7ED2", bases: [2063018] }],
  [20630190, { name: "\u51B0\u94BB", bases: [2063019] }],
  [20630200, { name: "\u5929\u901A\u5730\u660E", bases: [2063020] }],
  [20640010, { name: "\u4E00\u5B57\u65A9", bases: [2064001] }],
  [20640020, { name: "\u8349\u866B\u51B2\u51FB", bases: [2064002, 2045007] }],
  [20640030, { name: "\u6BD2\u4E1D", bases: [2064003] }],
  [20640040, { name: "\u77ED\u61A9", bases: [2064004] }],
  [20640050, { name: "\u866B\u8327", bases: [2064005] }],
  [20640060, { name: "\u731B\u6BD2\u70DF\u82B1", bases: [2064006] }],
  [20640070, { name: "\u9F99\u722A", bases: [2064007] }],
  [20640080, { name: "\u9F99\u606F", bases: [2064008] }],
  [20640090, { name: "\u80FD\u8017\u589E\u52A0", bases: [2064009] }],
  [20640100, { name: "\u80FD\u8017\u51CF\u5C11", bases: [2064010] }],
  [20640110, { name: "\u82B1\u7CBE\u7075", bases: [2064011] }],
  [20640120, { name: "\u7ED2\u7ED2", bases: [2064012] }],
  [20640130, { name: "\u6BCF\u4E00\u79CD\u7CFB\u522B\u5F3A\u5316\u4E00\u6B21\u5A01\u529B", bases: [2064013] }],
  [20640140, { name: "\u666E\u901A", bases: [2064014] }],
  [20640150, { name: "\u8349", bases: [2064015] }],
  [20640160, { name: "\u706B", bases: [2064016] }],
  [20640170, { name: "\u6C34", bases: [2064017] }],
  [20640180, { name: "\u5149", bases: [2064018] }],
  [20640190, { name: "\u5730", bases: [2064019] }],
  [20640200, { name: "\u51B0", bases: [2064020] }],
  [20640210, { name: "\u9F99", bases: [2064021] }],
  [20640220, { name: "\u7535", bases: [2064022] }],
  [20640230, { name: "\u6BD2", bases: [2064023] }],
  [20640240, { name: "\u866B", bases: [2064024] }],
  [20640250, { name: "\u6B66", bases: [2064025] }],
  [20640260, { name: "\u7FFC", bases: [2064026] }],
  [20640270, { name: "\u840C", bases: [2064027] }],
  [20640280, { name: "\u5E7D", bases: [2064028] }],
  [20640290, { name: "\u6076", bases: [2064029] }],
  [20640300, { name: "\u673A\u68B0", bases: [2064030] }],
  [20640310, { name: "\u5E7B", bases: [2064031] }],
  [20640320, { name: "\u5A01\u529B\u589E\u52A010", bases: [2064032] }],
  [20640330, { name: "\u83CA\u82B1\u68A8", bases: [2064034] }],
  [20640350, { name: "\u666E\u901A", bases: [2064035] }],
  [20640360, { name: "\u8349", bases: [2064036] }],
  [20640370, { name: "\u706B", bases: [2064037] }],
  [20640380, { name: "\u6C34", bases: [2064038] }],
  [20640390, { name: "\u5149", bases: [2064039] }],
  [20640400, { name: "\u5730", bases: [2064040] }],
  [20640410, { name: "\u51B0", bases: [2064041] }],
  [20640420, { name: "\u9F99", bases: [2064042] }],
  [20640430, { name: "\u7535", bases: [2064043] }],
  [20640440, { name: "\u6BD2", bases: [2064044] }],
  [20640450, { name: "\u866B", bases: [2064045] }],
  [20640460, { name: "\u6B66", bases: [2064046] }],
  [20640470, { name: "\u7FFC", bases: [2064047] }],
  [20640480, { name: "\u840C", bases: [2064048] }],
  [20640490, { name: "\u5E7D", bases: [2064049] }],
  [20640500, { name: "\u6076", bases: [2064050] }],
  [20640510, { name: "\u673A\u68B0", bases: [2064051] }],
  [20640520, { name: "\u5E7B", bases: [2064052] }],
  [20640530, { name: "\u52A0\u901F\u65F6\u7A7A", bases: [2064053] }],
  [20640540, { name: "\u65CB\u53F6\u866B", bases: [2064054] }],
  [20640550, { name: "\u968F\u673A\u6280\u80FD\u80FD\u8017-1", bases: [2064055] }],
  [20640560, { name: "\u7279\u5B9A\u6280\u80FD\u589E\u52A0\u91CA\u653E\u6B21\u6570", bases: [2064056] }],
  [20640570, { name: "\u7279\u5B9A\u6280\u80FD\u80FD\u8017-2", bases: [2064057] }],
  [20640580, { name: "\u672C\u56DE\u5408\u4F7F\u7528\u7684\u6280\u80FD\u83B7\u5F97\u8FC5\u6377", bases: [2064058] }],
  [20640590, { name: "\u5AC9\u5992", bases: [2064059] }],
  [20640591, { name: "\u6E38\u5F0B", bases: [2064059] }],
  [20640600, { name: "\u6574\u70B9\u62A5\u65F6", bases: [2064060] }],
  [20640610, { name: "\u4E24\u4FA7\u6280\u80FD\u80FD\u8017-1", bases: [2064061] }],
  [20640620, { name: "\u8FDE\u51FB+2", bases: [2064062] }],
  [20640630, { name: "\u8FDE\u51FB+2", bases: [2064063] }],
  [20640640, { name: "\u52A0\u70ED", bases: [2064064] }],
  [20640660, { name: "\u6C34\u6CE2\u672F", bases: [2064066] }],
  [20640670, { name: "\u51B2\u649E", bases: [2064067] }],
  [20640680, { name: "\u629B\u77F3", bases: [2064068] }],
  [20640690, { name: "\u5149\u80FD\u805A\u96C6", bases: [2064069] }],
  [20640700, { name: "\u4E0D\u79FB", bases: [2064070] }],
  [20640710, { name: "\u4E0D\u79FB", bases: [2064071] }],
  [20640720, { name: "\u4E24\u4FA7\u6280\u80FD\u5A01\u529B+10", bases: [2064072] }],
  [20640730, { name: "\u4E24\u4FA7\u6280\u80FD\u80FD\u8017-1", bases: [2064073] }],
  [20640740, { name: "\u4F4D\u4E8E13\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064074, 2064076] }],
  [20640750, { name: "\u4F4D\u4E8E13\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064075, 2064076] }],
  [20640770, { name: "\u4F4D\u4E8E12\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064077] }],
  [20640780, { name: "\u4F4D\u4E8E12\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064078] }],
  [20640790, { name: "\u4F4D\u4E8E12\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064079] }],
  [20640800, { name: "\u4F4D\u4E8E12\u53F7\u4F4D\u65F6\u52A0\u6548\u679C", bases: [2064080] }],
  [20640810, { name: "\u7EDA\u70C2\u661F\u706B\u5A01\u529B\u7FFB\u500D", bases: [2064081] }],
  [20640860, { name: "\u4F7F\u7528\u653B\u51FB\u6280\u80FD\u589E\u52A0\u51CF\u76CA\u5C42\u6570", bases: [2064086] }],
  [20640870, { name: "\u75BE\u98CE\u8FDE\u88AD", bases: [2064087] }],
  [20640880, { name: "\u8349\u866B\u51B2\u51FB", bases: [2064088] }],
  [20640890, { name: "\u8D85\u7EA7\u7CD6\u679C", bases: [2064089] }],
  [20640900, { name: "\u793A\u5F31", bases: [2064090] }],
  [20640910, { name: "\u8D64\u5B50\u4E4B\u5FC3", bases: [2064091] }],
  [20640920, { name: "\u751C\u5FC3\u7EED\u822A", bases: [2064092] }],
  [20640930, { name: "\u751C\u5FC3\u7EED\u822A", bases: [2064093] }],
  [20640940, { name: "\u6492\u5A07", bases: [2064094] }],
  [20650010, { name: "\u955C\u50CF\u53CD\u5C04", bases: [2065001] }],
  [20660010, { name: "\u56DE\u5408\u7ED3\u675F\u9636\u6BB5\u5982\u679C\u635F\u5931\u751F\u547D\uFF0C\u6062\u590D1\u80FD\u91CF", bases: [2066001] }],
  [20660020, { name: "\u3010\u5546\u6D4B\u7248\u672C\u3011\u9996\u9886\u6218\u786C\u5316\u76AE\u80A4\uFF1A\u56DE\u5408\u7ED3\u675F\u9636\u6BB5\u53D7\u5230\u7684\u4F24\u5BB3\u964D\u4F4E20%", bases: [2066002] }],
  [20660030, { name: "\u3010\u5546\u6D4B\u7248\u672C\u3011\u56E2\u4F53\u6218\u786C\u5316\u76AE\u80A4\uFF1A\u56DE\u5408\u7ED3\u675F\u9636\u6BB5\u53D7\u5230\u7684\u4F24\u5BB3\u964D\u4F4E60%", bases: [2066003] }],
  [20670010, { name: "\u6BCF\u6B21\u5E94\u5BF9\u6210\u529F\uFF0C\u6062\u590D2\u80FD\u91CF", bases: [2067001] }],
  [20670020, { name: "\u51CF\u80A5\u732B", bases: [2067002] }],
  [20670030, { name: "\u53D7\u8EAB", bases: [2067003] }],
  [20670040, { name: "\u9A6C\u6B65", bases: [2067004] }],
  [20670050, { name: "\u64D2\u62FF", bases: [2067005] }],
  [20670060, { name: "\u6307\u6325\u5BB6", bases: [2067006] }],
  [20670070, { name: "\u6597\u6280", bases: [2067007] }],
  [20670080, { name: "\u5E94\u5BF9\u6210\u529F\u5F3A\u5316\u7279\u5B9A\u6280\u80FD\u8FDE\u51FB", bases: [2067008] }],
  [20670090, { name: "\u5E94\u5BF9\u6210\u529F\u4E0B\u56DE\u5408\u5148\u5236+1", bases: [2067009] }],
  [20670100, { name: "\u5267\u60C5\u89C4\u5219--\u5E94\u5BF9\u6210\u529F\u653B\u51FB+10%", bases: [2067010] }],
  [20670110, { name: "\u901A\u7528AI--\u5E94\u5BF9\u6210\u529F\u7ED9\u81EA\u5DF1\u52A0\u6807\u8BB0", bases: [2067011] }],
  [20670120, { name: "\u6267\u5B50\u5B9A\u8C0B", bases: [2067012, 2067013, 2067014] }],
  [20670150, { name: "\u89C4\u5219--\u5E94\u5BF9\u6210\u529F\u540E\uFF0C\u4E0B\u56DE\u5408\u53D7\u4F24\u964D\u4F4E50%", bases: [2067015] }],
  [20670160, { name: "\u9488\u950B\u76F8\u5BF9", bases: [2067016] }],
  [20670170, { name: "\u51B0\u8001\u864E", bases: [2067017] }],
  [20670180, { name: "\u4E0A\u53E4\u6218\u9F99", bases: [2067018] }],
  [20670190, { name: "\u5E94\u5BF9\u6210\u529F\u4E0B\u56DE\u5408\u5A01\u529B\u7FFB\u500D", bases: [2067019] }],
  [20670200, { name: "\u5E94\u5BF9\u6210\u529F\u4E0B\u56DE\u5408\u80FD\u8017-5", bases: [2067020] }],
  [20670210, { name: "\u72B6\u6001\u5E94\u5BF9\u6210\u529F\u7ED9\u654C\u65B9\u7981\u9522\u4E00\u56DE\u5408", bases: [2067021] }],
  [20670220, { name: "\u4FDD\u536B", bases: [2067022] }],
  [20670230, { name: "\u597D\u8C61\u574F\u8C61", bases: [2067023] }],
  [20670240, { name: "\u817E\u632A", bases: [2067024] }],
  [20670250, { name: "\u4FDD\u536B", bases: [2067025] }],
  [20670260, { name: "\u597D\u8C61\u574F\u8C61", bases: [2067026] }],
  [20670270, { name: "\u817E\u632A", bases: [2067027] }],
  [20670280, { name: "\u89C4\u5219--\u5E94\u5BF9\u6210\u529F\uFF0C\u83B7\u5F9710\u80FD\u91CF", bases: [2067028] }],
  [20670290, { name: "\u89C4\u5219--\u5E94\u5BF9\u6210\u529F\uFF0C20%\u5168\u5C5E\u6027\u548C10\u80FD\u91CF", bases: [2067029, 2067028] }],
  [20680010, { name: "\u6BD2\u7259", bases: [2068001] }],
  [20680020, { name: "\u6307\u6325\u5BB6", bases: [2068002] }],
  [20680030, { name: "\u7075\u72D0", bases: [2068003] }],
  [20680040, { name: "\u5A01\u6151", bases: [2068004] }],
  [20680050, { name: "\u6BCF\u6B21\u4E3B\u52A8\u6539\u53D8\u81EA\u8EAB\u6280\u80FD\u65F6\uFF0C\u6062\u590D\u81EA\u8EAB10%\u6700\u5927\u751F\u547D", bases: [2068005, 2068006] }],
  [20680070, { name: "\u6BCF\u51C6\u59071\u6B21\uFF0C\u80FD\u8017-1\u3002", bases: [2068007] }],
  [20680080, { name: "\u51C6\u5907\u671F\u95F4\uFF0C\u9632\u5FA1\u63D0\u9AD8", bases: [2068008] }],
  [20680081, { name: "\u51C6\u5907\u671F\u95F4\uFF0C\u9632\u5FA1\u63D0\u9AD8", bases: [2068008] }],
  [20680090, { name: "\u50B2\u6162", bases: [2068009] }],
  [20680100, { name: "\u79FB\u9664\u5047\u840C\u5316\u65F6\uFF0C\u79FB\u9664\u4E00\u5C42\u80FD\u8017\u52A01", bases: [2068010] }],
  [20680110, { name: "\u79FB\u9664\u5047\u840C\u5316\u65F6\uFF0C\u56DE\u5408\u672B\u52A0\u4E00\u6B21\u840C\u5316\u6807\u8BB0", bases: [2068011] }],
  [20680120, { name: "\u6BD2\u7259", bases: [2068012] }],
  [20680130, { name: "\u8D4B\u4E88\u51BB\u7ED3\u65F6\uFF0C\u52A0\u4E2A\u6807\u8BB0", bases: [2068013] }],
  [20680131, { name: "\u8D4B\u4E88\u51BB\u7ED3\u65F6\uFF0C\u52A0\u4E2A\u6807\u8BB0\uFF08\u9996\u9886\uFF09", bases: [2068013] }],
  [20680140, { name: "\u8D4B\u4E88\u51BB\u7ED3\u65F6\uFF0C\u9644\u52A0\u5C42\u6570\u68C0\u6D4B\u6807\u8BB0", bases: [2068014] }],
  [20680150, { name: "\u89C4\u5219--\u80FD\u8017\u589E\u52A0\u65F6\u653B\u51FB\u964D\u4F4E\uFF0C\u80FD\u8017\u964D\u4F4E\u65F6\uFF0C\u653B\u51FB\u589E\u52A0", bases: [2068015, 2068016] }],
  [20690010, { name: "\u5206\u4EAB", bases: [2069001] }],
  [20700010, { name: "\u56DE\u5408\u7ED3\u675F\u65F6\uFF0C\u5982\u679C\u573A\u4E0A\u7684\u53CB\u65B9\u7CBE\u7075\u80FD\u91CF\u4E3A0\uFF0C\u5219\u4F1A\u5C06\u53CB\u65B9\u7CBE\u7075\u66FF\u6362", bases: [2070001] }],
  [20700020, { name: "\u56DE\u5408\u7ED3\u675F\u65F6\uFF0C\u5982\u679C\u573A\u4E0A\u7684\u53CB\u65B9\u7CBE\u7075\u80FD\u91CF\u4E3A0\uFF0C\u5219\u4F1A\u5C06\u53CB\u65B9\u7CBE\u7075\u66FF\u6362", bases: [2070002] }],
  [20710010, { name: "\u7EFF\u6D32\u731B\u72B8\u8C61", bases: [2071001] }],
  [20710020, { name: "\u5728\u573A\u4E0B\u65F6\uFF0C\u6BCF\u56DE\u5408\u83B7\u5F972\u5C42\u653B\u51FB\u5F3A\u5316\uFF0C\u5728\u573A\u4E0A\u65F6\uFF0C\u6BCF\u56DE\u5408\u51CF\u5C111\u5C42", bases: [2071002] }],
  [20720010, { name: "\u5C0F\u9F20\u736D", bases: [2072001] }],
  [20720020, { name: "\u51B0\u94BB0", bases: [2072002] }],
  [20720030, { name: "\u51B0\u94BB1", bases: [2072003] }],
  [20720040, { name: "\u51B0\u94BB2", bases: [2072004] }],
  [20720050, { name: "\u51B0\u94BB3", bases: [2072005] }],
  [20720060, { name: "\u51B0\u94BB4", bases: [2072006] }],
  [20720070, { name: "\u51B0\u94BB5", bases: [2072007] }],
  [20720080, { name: "\u51B0\u94BB6", bases: [2072008] }],
  [20720090, { name: "\u51B0\u94BB7", bases: [2072009] }],
  [20720100, { name: "\u51B0\u94BB8", bases: [2072010] }],
  [20720110, { name: "\u51B0\u94BB9", bases: [2072011] }],
  [20720120, { name: "\u51B0\u94BB10", bases: [2072012] }],
  [20720130, { name: "\u51B0\u94BB11", bases: [2072013] }],
  [20720140, { name: "\u51B0\u94BB12", bases: [2072014] }],
  [20720150, { name: "\u51B0\u94BB13", bases: [2072015] }],
  [20720160, { name: "\u51B0\u94BB14", bases: [2072016] }],
  [20720170, { name: "\u51B0\u94BB15", bases: [2072017] }],
  [20720180, { name: "\u51B0\u94BB16", bases: [2072018] }],
  [20720190, { name: "\u51B0\u94BB17", bases: [2072019] }],
  [20720200, { name: "\u51B0\u94BB18", bases: [2072020] }],
  [20720210, { name: "\u51B0\u94BB19", bases: [2072021] }],
  [20720220, { name: "\u51B0\u94BB20", bases: [2072022] }],
  [20720230, { name: "\u51B0\u94BB21", bases: [2072023] }],
  [20720240, { name: "\u51B0\u94BB22", bases: [2072024] }],
  [20720250, { name: "\u51B0\u94BB23", bases: [2072025] }],
  [20720260, { name: "\u51B0\u94BB24", bases: [2072026] }],
  [20720270, { name: "\u51B0\u94BB25", bases: [2072027] }],
  [20720280, { name: "\u51B0\u94BB26", bases: [2072028] }],
  [20720290, { name: "\u51B0\u94BB27", bases: [2072029] }],
  [20720300, { name: "\u51B0\u94BB28", bases: [2072030] }],
  [20720310, { name: "\u51B0\u94BB29", bases: [2072031] }],
  [20720320, { name: "\u51B0\u94BB30", bases: [2072032] }],
  [20720330, { name: "\u51B0\u94BB31", bases: [2072033] }],
  [20720340, { name: "\u51B0\u94BB32", bases: [2072034] }],
  [20720350, { name: "\u51B0\u94BB33", bases: [2072035] }],
  [20720360, { name: "\u51B0\u94BB34", bases: [2072036] }],
  [20720370, { name: "\u51B0\u94BB35", bases: [2072037] }],
  [20720380, { name: "\u51B0\u94BB36", bases: [2072038] }],
  [20720390, { name: "\u51B0\u94BB37", bases: [2072039] }],
  [20720400, { name: "\u51B0\u94BB38", bases: [2072040] }],
  [20720410, { name: "\u51B0\u94BB39", bases: [2072041] }],
  [20720420, { name: "\u51B0\u94BB40", bases: [2072042] }],
  [20720430, { name: "\u51B0\u94BB41", bases: [2072043] }],
  [20720440, { name: "\u51B0\u94BB42", bases: [2072044] }],
  [20720450, { name: "\u51B0\u94BB43", bases: [2072045] }],
  [20720460, { name: "\u51B0\u94BB44", bases: [2072046] }],
  [20720470, { name: "\u51B0\u94BB45", bases: [2072047] }],
  [20720480, { name: "\u51B0\u94BB46", bases: [2072048] }],
  [20720490, { name: "\u51B0\u94BB47", bases: [2072049] }],
  [20720500, { name: "\u51B0\u94BB48", bases: [2072050] }],
  [20720510, { name: "\u51B0\u94BB49", bases: [2072051] }],
  [20720520, { name: "\u51B0\u94BB50", bases: [2072052] }],
  [20720530, { name: "\u51B0\u94BB51", bases: [2072053] }],
  [20720540, { name: "\u51B0\u94BB52", bases: [2072054] }],
  [20720550, { name: "\u51B0\u94BB53", bases: [2072055] }],
  [20720560, { name: "\u51B0\u94BB54", bases: [2072056] }],
  [20720570, { name: "\u51B0\u94BB55", bases: [2072057] }],
  [20720580, { name: "\u51B0\u94BB56", bases: [2072058] }],
  [20720590, { name: "\u51B0\u94BB57", bases: [2072059] }],
  [20720600, { name: "\u51B0\u94BB58", bases: [2072060] }],
  [20720610, { name: "\u51B0\u94BB59", bases: [2072061] }],
  [20730010, { name: "\u79BB\u573A\u79FB\u9664\u654C\u4EBA\u6240\u6709\u6280\u80FD\u80FD\u8017-2\u548C\u653B\u51FB\u529B\u964D\u4F4E50%", bases: [2073001] }],
  [20730020, { name: "\u79BB\u573A\u79FB\u9664\u81EA\u8EAB\u6240\u6709\u6280\u80FD\u80FD\u8017-2\u548C\u653B\u51FB\u529B\u964D\u4F4E50%", bases: [2073002] }],
  [20730030, { name: "\u51B0\u94BB\u79BB\u573A\u79FB\u9664", bases: [2073003] }],
  [20730040, { name: "\u51B0\u94BB\u79BB\u573A\u79FB\u9664", bases: [2073004, 2073003] }],
  [20730050, { name: "\u79BB\u573A\u79FB\u966420320241", bases: [2073005] }],
  [20730060, { name: "\u79BB\u573A\u5C06\u4E2D\u6BD2\u5370\u8BB0\u53D8\u4E3A\u4E2D\u6BD2\u6548\u679C", bases: [2073006] }],
  [20730070, { name: "\u79BB\u573A\u65F6\u56DE\u6EE1\u80FD\u91CF", bases: [2073007] }],
  [20730080, { name: "\u79BB\u573A\u79FB\u966420320241", bases: [2073008, 2073009] }],
  [20730100, { name: "\u79BB\u573A\u79FB\u9664\u840C\u5316\u6807\u8BB0\u548C\u840C\u5316icon", bases: [2073010] }],
  [20730110, { name: "\u79BB\u573A\u5F3A\u53167110380", bases: [2073011] }],
  [20730120, { name: "\u79BB\u573A\u5F3A\u53167110400", bases: [2073012] }],
  [20730130, { name: "\u6B7B\u4EA1\u83B7\u5F97\u5012\u8BA1\u65F6\u590D\u6D3B", bases: [2073013] }],
  [20730140, { name: "\u79BB\u573A\u65F6\u5C06\u8D1F\u9762\u6548\u679C\u7ED9\u654C\u65B9", bases: [2073014] }],
  [20730150, { name: "\u79BB\u573A\u65F6\u6765\u6E90\u56DE\u80FD\u91CF", bases: [2073015] }],
  [20730160, { name: "\u865A\u5047\u5B9D\u7BB1", bases: [2073016] }],
  [20730170, { name: "\u79BB\u573A\u9A71\u656320860040", bases: [2073017] }],
  [20730180, { name: "\u79BB\u573A\u83B7\u5F97\u4E13\u6CE8\u529B", bases: [2073018] }],
  [20730190, { name: "\u79BB\u573A\u83B7\u5F97\u4E13\u6CE8\u529B\u9996\u9886", bases: [2073019] }],
  [20730200, { name: "\u6B7B\u4EA1\u83B7\u5F97\u9A71\u6563\u84C4\u529B", bases: [2073020] }],
  [20730210, { name: "\u79BB\u573A\u83B7\u5F97\u968F\u673A\u5E7B\u5316", bases: [2073021] }],
  [20730230, { name: "\u79BB\u573A\u83B7\u5F97\u6E05\u9664\u5BF9\u65B920100091", bases: [2073023] }],
  [20730240, { name: "\u6B7B\u4EA1\u65F6\u6765\u6E90\u52A0\u53CC\u653B", bases: [2073024] }],
  [20740010, { name: "\u80FD\u91CF\u6062\u590D\u500D\u7387\u4E3A0", bases: [2074001] }],
  [20750010, { name: "\u53CC\u5411\u5149\u901F", bases: [2075001] }],
  [20750020, { name: "\u9668\u843D", bases: [2075002] }],
  [20750021, { name: "\u9668\u843D", bases: [2075002] }],
  [20750030, { name: "\u4E2D\u6BD2\u89E6\u53D1\u4E24\u6B21", bases: [2075003, 2075004, 2075005] }],
  [20760010, { name: "\u68A6\u6E38", bases: [2076001] }],
  [20760020, { name: "\u731B\u72B8\u8C61", bases: [2076002] }],
  [20760030, { name: "\u503E\u8F67", bases: [2076003] }],
  [20760040, { name: "\u7ED2\u7ED2\u7279\u653B", bases: [2076004] }],
  [20770010, { name: "\u6280\u80FD\u680F\u5185\u7B2C\u4E00\u6280\u80FD\uFF0C\u4F1A\u83B7\u5F97\u8FC5\u6377\u548C\u4F20\u52A8", bases: [2077001] }],
  [20770020, { name: "\u61A8\u61A8\u7164\u7403", bases: [2077002] }],
  [20770030, { name: "\u9524\u5934\u9E73", bases: [2077003] }],
  [20770040, { name: "\u5F53\u6280\u80FD\u80FD\u8017=0\uFF0C\u6B64\u6280\u80FD\u53EF\u4EE5\u989D\u5916\u8D4B\u4E88\u76EE\u68071\u5C42\u4E2D\u6BD2", bases: [2077004] }],
  [20770050, { name: "1\u4F4D\u7F6E\u7684\u6280\u80FD\uFF0C\u80FD\u8017\u964D\u4F4E1", bases: [2077005] }],
  [20770060, { name: "2\u4F4D\u7F6E\u7684\u6280\u80FD\uFF0C\u80FD\u8017\u964D\u4F4E2", bases: [2077006] }],
  [20770070, { name: "3\u4F4D\u7F6E\u7684\u6280\u80FD\uFF0C\u80FD\u8017\u964D\u4F4E3", bases: [2077007] }],
  [20770080, { name: "4\u4F4D\u7F6E\u7684\u6280\u80FD\uFF0C\u80FD\u8017\u964D\u4F4E4", bases: [2077008] }],
  [20770090, { name: "4\u53F7\u6280\u80FD\u4F20\u52A8", bases: [2077009] }],
  [20770100, { name: "4\u53F7\u6280\u80FD\u8D4B\u4E886\u707C\u70E7", bases: [2077010] }],
  [20770110, { name: "\u9F99\u7CFB\u6280\u80FD\u83B7\u5F97\u8FC5\u6377", bases: [2077011] }],
  [20770120, { name: "\u7279\u6B8A\u6218\u6597\u88AB\u52A8-\u968F\u673A\u53D8\u6210\u5DF2\u5B66\u4E60\u7684\u6280\u80FD", bases: [2077012] }],
  [20770130, { name: "\u5355\u7EAF\u4E92\u6BB4", bases: [2077014] }],
  [20770150, { name: "\u80FD\u8017\u8D8A\u4F4E\u7684\u6280\u80FD\u4F24\u5BB3\u8D8A\u9AD8", bases: [2077015] }],
  [20770160, { name: "\u503E\u624E\u6DF1\u84DD\u9CB8", bases: [2077016] }],
  [20770170, { name: "\u503E\u624E\u6DF1\u84DD\u9CB8", bases: [2077017] }],
  [20770180, { name: "\u503E\u624E\u6DF1\u84DD\u9CB8", bases: [2077018] }],
  [20770190, { name: "\u503E\u624E\u6DF1\u84DD\u9CB8", bases: [2077019] }],
  [20780010, { name: "\u76EE\u7A7A", bases: [2078001] }],
  [20780020, { name: "\u5B9A\u5411\u7CBE\u70BC", bases: [2078002] }],
  [20790010, { name: "\u53CC\u706F\u9C7C", bases: [2079001] }],
  [20790011, { name: "\u89C4\u5219--\u80FD\u8017\u964D\u4F4E\u53D8\u4E3A\u80FD\u8017\u589E\u52A0\uFF0C\u53CD\u4E4B\u4EA6\u7136", bases: [2079001] }],
  [20800010, { name: "\u72EC\u773C\u602A1", bases: [2080001] }],
  [20830010, { name: "\u5723\u7FBD\u7FFC\u738B", bases: [2083001] }],
  [20840010, { name: "\u78C1\u529B", bases: [2084001] }],
  [20840020, { name: "\u78C1\u529B", bases: [2084002] }],
  [20840030, { name: "\u8861\u91CF", bases: [2084003, 2084004] }],
  [20840040, { name: "\u8861\u91CF", bases: [2084006, 2084005] }],
  [20860010, { name: "\u7EFF\u7FFC\u9E1F", bases: [2086001] }],
  [20860020, { name: "\u840C\u5316\u7528", bases: [2086002] }],
  [20860030, { name: "\u840C\u53163\u7684\u6548\u679C\u7ED1\u5B9A", bases: [2086003] }],
  [20860040, { name: "\u6536\u5230\u9A71\u6563\u65F6\u7ED9\u6765\u6E90\u5949\u732E", bases: [2086004] }],
  [20860050, { name: "\u591C\u56DE\u7280\u725B", bases: [2086005] }],
  [20860060, { name: "\u591C\u56DE\u7280\u725B", bases: [2086006] }],
  [20870010, { name: "\u8150\u690D\u5FAA\u73AF", bases: [2087001] }],
  [20880010, { name: "\u84C4\u529B\u5047", bases: [2088001, 2017078, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20880020, { name: "\u84C4\u529B\u5047", bases: [2088002, 2017078, 2003004, 2003006, 2003008, 2003009, 2003010, 2003011, 2003012, 2003013, 2003014, 2003015, 2003020, 2003028, 2003029, 2003030, 2003031, 2003032] }],
  [20890010, { name: "\u5669\u68A6\u62A4\u76FE", bases: [2001070] }],
  [20890020, { name: "\u6298\u5C04", bases: [2089001] }],
  [20890030, { name: "\u77FF\u6676\u866B", bases: [2089002] }],
  [20890040, { name: "\u5149\u6280\u80FD", bases: [2089003] }],
  [20890041, { name: "\u82B1\u857E\u517D", bases: [2089004] }],
  [20890050, { name: "\u7A83\u5149\u868A", bases: [2089005] }],
  [20890060, { name: "\u75BE\u5149\u5343\u517D", bases: [2089006] }],
  [20890070, { name: "\u7ED2\u7ED2", bases: [2089007] }],
  [20890080, { name: "\u5929\u901A\u5730\u660E", bases: [2089008] }],
  [20900010, { name: "\u5149\u6280\u80FD", bases: [2090001] }],
  [20910010, { name: "\u4FB5\u8680", bases: [2091001, 2091009, 2091010] }],
  [20910020, { name: "\u81EA\u8EAB\u6BCF\u5C42\u840C\u5316\u8FDE\u51FB+1", bases: [2091002] }],
  [20910030, { name: "\u76EE\u6807\u6BCF\u5C42\u661F\u9668\u8FDE\u51FB+1", bases: [2091003] }],
  [20910040, { name: "\u81EA\u8EAB\u6BCF\u5C42\u840C\u5316\u8FDE\u51FB+1", bases: [2091004] }],
  [20910050, { name: "\u76EE\u6807\u6BCF\u5C42\u4E2D\u6BD2\u51CF\u4F24\u52A010", bases: [2091005] }],
  [20910060, { name: "\u81EA\u8EAB\u6BCF\u5C42\u840C\u5316\u8FDE\u51FB\u7FFB\u500D", bases: [2091006] }],
  [20910070, { name: "\u6591\u67AD", bases: [2091007] }],
  [20910080, { name: "\u7A83\u5149\u868A", bases: [2091008] }],
  [20910110, { name: "\u53EF\u70E4\u6C6A", bases: [2091011] }],
  [20920010, { name: "\u96EA\u5F71\u5A03\u5A03", bases: [2092001] }],
  [20920020, { name: "\u51B0\u5C01", bases: [2092002] }],
  [20920030, { name: "\u5949\u732E1", bases: [2092003] }],
  [20920040, { name: "\u5949\u732E2", bases: [2092004] }],
  [20920050, { name: "\u5949\u732E3", bases: [2092005] }],
  [20920060, { name: "\u5949\u732E4", bases: [2092006] }],
  [20920070, { name: "\u5949\u732E5", bases: [2092007] }],
  [20920080, { name: "\u65E0\u5DEE\u522B\u8FC7\u6EE4", bases: [2092008] }],
  [20920090, { name: "\u654C\u65B9\u5165\u573A\u4E2D\u6BD2", bases: [2092009] }],
  [20920100, { name: "\u654C\u65B9\u5165\u573A\u6765\u6E90\u83B7\u5F97\u80FD\u8017\u964D\u4F4E", bases: [2092010] }],
  [20920110, { name: "\u53CB\u519B\u514D\u75AB\u7C89\u661F\u661F\u79BB\u573A", bases: [2092011] }],
  [20920120, { name: "\u654C\u65B9\u5165\u573A\u5931\u53BB\u80FD\u91CF", bases: [2092012] }],
  [20920130, { name: "\u654C\u65B9\u7EE7\u627F", bases: [2092013] }],
  [20920140, { name: "\u654C\u4EBA\u8FDE\u51FB\u6570\u56FA\u5B9A\u4E3A2-\u9886\u5730\u8BD5\u70BC\u8BCD\u6761", bases: [2092014] }],
  [20920150, { name: "\u654C\u65B9\u5165\u573A\u6765\u6E90\u83B7\u5F97\u80FD\u8017\u964D\u4F4E", bases: [2092015] }],
  [20930010, { name: "\u5165\u573A\u9996\u8F6E\u7269\u653B\u52A0100", bases: [2093001] }],
  [20930020, { name: "\u5165\u573A\u9996\u56DE\u5408\uFF0C\u6280\u80FD\u53EF\u4EE5\u91CA\u653E2\u6B21\u3002", bases: [2093002] }],
  [20930030, { name: "\u7535\u7CFB\u6280\u80FD\u9996\u6B21\u91CA\u653E\u65F6\u80FD\u8017\u964D\u4F4E", bases: [2093003] }],
  [20930040, { name: "\u75351", bases: [2093004] }],
  [20930050, { name: "\u75353", bases: [2093005] }],
  [20930060, { name: "\u75354", bases: [2093006] }],
  [20930070, { name: "\u75357", bases: [2093007] }],
  [20930080, { name: "\u84C4\u7535\u5370\u8BB0", bases: [2093008] }],
  [20930081, { name: "\u84C4\u7535\u5370\u8BB0", bases: [2093008] }],
  [20930090, { name: "\u75351", bases: [2093009] }],
  [20930100, { name: "\u5165\u573A\u9996\u56DE\u5408\uFF0C\u6280\u80FD\u53EF\u4EE5\u91CA\u653E2\u6B21\u3002", bases: [2093010] }],
  [20930110, { name: "\u5165\u573A\u9996\u56DE\u5408\uFF0C\u6280\u80FD\u5A01\u529B\u63D0\u9AD840", bases: [2093011] }],
  [20930120, { name: "\u62A4\u4E3B\u72AC", bases: [2093012] }],
  [20930130, { name: "\u62A4\u4E3B\u72AC\u9996\u9886", bases: [2093013] }],
  [20930140, { name: "\u653B\u51FB\u6280\u80FD\u9996\u6B21\u91CA\u653E\u65F6\u654C\u65B9\u6280\u80FD\u80FD\u8017+2", bases: [2093014] }],
  [20940010, { name: "\u661F\u9668\u5370\u8BB0", bases: [2094001] }],
  [20940011, { name: "\u661F\u9668\u5370\u8BB0", bases: [2094001] }],
  [20950010, { name: "\u5148\u950B", bases: [2095001] }],
  [20960010, { name: "\u5669\u68A6\u62A4\u76FE--\u4F2A\u5669\u68A6", bases: [2096001, 2003040] }],
  [20960011, { name: "\u5669\u68A6\u62A4\u76FE--\u4F2A\u5669\u68A61", bases: [2096001, 2003040] }],
  [20960020, { name: "\u5669\u68A6\u62A4\u76FE--\u771F\u5669\u68A6", bases: [2096002, 2003040] }],
  [20970010, { name: "\u6539\u53D8idle", bases: [2097001] }],
  [20980010, { name: "\u666E\u901A", bases: [2098001] }],
  [20980020, { name: "\u8349", bases: [2098002] }],
  [20980030, { name: "\u706B", bases: [2098003] }],
  [20980040, { name: "\u6C34", bases: [2098004] }],
  [20980050, { name: "\u5149", bases: [2098005] }],
  [20980060, { name: "\u5730", bases: [2098006] }],
  [20980070, { name: "\u51B0", bases: [2098007] }],
  [20980080, { name: "\u9F99", bases: [2098008] }],
  [20980090, { name: "\u7535", bases: [2098009] }],
  [20980100, { name: "\u6BD2", bases: [2098010] }],
  [20980110, { name: "\u866B", bases: [2098011] }],
  [20980120, { name: "\u6B66", bases: [2098012] }],
  [20980130, { name: "\u7FFC", bases: [2098013] }],
  [20980140, { name: "\u840C", bases: [2098014] }],
  [20980150, { name: "\u5E7D", bases: [2098015] }],
  [20980151, { name: "\u6591\u67AD", bases: [2098015] }],
  [20980160, { name: "\u6076", bases: [2098016] }],
  [20980170, { name: "\u673A\u68B0", bases: [2098017] }],
  [20980180, { name: "\u5E7B", bases: [2098018] }],
  [20990010, { name: "\u53D8\u7BB1\u5B50", bases: [2099001] }],
  [20990020, { name: "\u53D8\u968F\u673A\u53CB\u65B9\u7CBE\u7075", bases: [2099002] }],
  [21000010, { name: "\u6BCF\u7528\u5730\u7CFB\u56DEX\u3002", bases: [2100001] }],
  [21000020, { name: "\u961F\u53CB\u5E94\u5BF9\u56DE\u80FD\u91CF", bases: [2100002] }],
  [21000030, { name: "\u6BCF\u7528\u706B\u7CFB\u56DEX\u3002", bases: [2100003] }],
  [21000040, { name: "\u654C\u4EBA\u4F11\u606F\uFF0C\u654C\u4EBA\u66FF\u6362\u7CBE\u7075\u83B7\u5F97\u653B\u51FB\u5F3A\u5316", bases: [2100004] }],
  [21000060, { name: "\u6BCF\u7528\u51B0\u7CFB\u56DEX\u3002", bases: [2100006] }],
  [21000070, { name: "\u6B66\u7CFB\u7CBE\u7075\u884C\u52A8\u5168\u5C5E\u6027+", bases: [2100007] }],
  [21010010, { name: "\u5EF6\u957F\u5165\u573A\u6548\u679C\u4E00\u56DE\u5408", bases: [2101001] }],
  [21020010, { name: "\u793A\u5F31", bases: [2102001] }],
  [21020020, { name: "\u8D64\u5B50\u4E4B\u5FC3", bases: [2102002] }],
  [21020030, { name: "\u751C\u5FC3\u62A4\u76FE", bases: [2102003] }],
  [21020040, { name: "\u840C\u5316", bases: [2102004] }],
  [21020050, { name: "\u6492\u5A07", bases: [2102005] }],
  [21020060, { name: "\u751F\u65E5\u86CB\u7CD5", bases: [2102006] }],
  [21020070, { name: "\u53D8\u8EAB\u68CB\u7EEE\u540E\u767D\u5B50", bases: [2102007] }],
  [21020080, { name: "\u8D85\u7EA7\u7CD6\u679C", bases: [2102008] }],
  [21020090, { name: "\u53D8\u8EAB\u68CB\u7EEE\u540E\u9ED1\u5B50", bases: [2102009] }],
  [21020100, { name: "\u53D8\u8EAB\u5E7B\u738B--\u5267\u60C5", bases: [2102010, 2056045] }],
  [21030010, { name: "\u673A\u68B0\u53D8\u5F0F", bases: [2103001] }],
  [21030020, { name: "\u56DE\u58F0\u5B9A\u4F4D", bases: [2103002] }],
  [21040010, { name: "\u9B54\u529B\u6740\u624B", bases: [2104001] }],
  [21040011, { name: "\u9B54\u529B\u6740\u624B", bases: [2104001] }],
  [21040012, { name: "\u68CB\u7EEE\u56FD\u738B", bases: [2104001, 2104001, 2104001, 2104001] }],
  [21050010, { name: "\u68C0\u6D4B\u5DF2\u7ECF\u5B66\u4E60\u6280\u80FD", bases: [2105001] }],
  [21050020, { name: "\u68C0\u6D4B\u5DF2\u7ECF\u5B66\u4E60\u6280\u80FD", bases: [2105002] }],
  [21060010, { name: "\u673A\u68B0\u53D8\u5F0F", bases: [2106001] }],
  [21060020, { name: "\u6539\u53D8\u4F4D\u7F6E\u65F6\u5A01\u529B+20", bases: [2106002] }],
  [21070010, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u5A01\u529B+20", bases: [2107001] }],
  [21070020, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u8FDE\u51FB+2", bases: [2107002] }],
  [21070030, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u964D\u4F4E\u901F\u5EA6", bases: [2107003] }],
  [21070040, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u63D0\u9AD8\u6280\u80FD\u5A01\u529B", bases: [2107004] }],
  [21070050, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u8FDE\u51FB\u7FFB\u500D", bases: [2107005] }],
  [21070060, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u63D0\u9AD8\u9B54\u653B", bases: [2107006] }],
  [21070070, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u56DE7\u9B54\u529B", bases: [2107007] }],
  [21070080, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u5A01\u529B\u7FFB\u500D", bases: [2107008] }],
  [21070090, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u56DE7\u9B54\u529B", bases: [2107009] }],
  [21070100, { name: "\u82E5\u654C\u65B9\u672C\u56DE\u5408\u5165\u573A\u5219\u5A01\u529B\u7FFB\u500D", bases: [2107010] }],
  [21080010, { name: "\u4EC5\u6280\u80FD\u5A01\u529B+10", bases: [2108001] }],
  [21080011, { name: "\u4EC5\u6280\u80FD\u5A01\u529B+10", bases: [2108001] }],
  [21080012, { name: "\u5F53\u5934\u68D2\u559D+180", bases: [2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011] }],
  [21080020, { name: "\u4EC5\u6280\u80FD\u5A01\u529B-10", bases: [2108002] }],
  [21080030, { name: "\u4EC5\u6280\u80FD\u80FD\u8017+1", bases: [2108003] }],
  [21080040, { name: "\u4EC5\u6280\u80FD\u80FD\u8017-1", bases: [2108004] }],
  [21080041, { name: "\u4EC5\u6280\u80FD\u80FD\u8017-1", bases: [2108004] }],
  [21080050, { name: "\u4EC5\u6280\u80FD\u8FDE\u51FB\u6570+1", bases: [2108005] }],
  [21080060, { name: "\u4EC5\u6280\u80FD\u8FDE\u51FB\u6570-1", bases: [2108006] }],
  [21080070, { name: "\u4EC5\u6280\u80FD\u5148\u5236+1", bases: [2108007] }],
  [21080080, { name: "\u4EC5\u6280\u80FD\u5148\u5236-1", bases: [2108008] }],
  [21080090, { name: "\u4EC5\u6280\u80FD\u8FDE\u7EED\u91CA\u653E\u6B21\u6570+1", bases: [2108009] }],
  [21080091, { name: "\u611F\u7535", bases: [2108009] }],
  [21080100, { name: "\u4EC5\u6280\u80FD\u8FDE\u7EED\u91CA\u653E\u6B21\u6570-1", bases: [2108010] }],
  [21080110, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B+10", bases: [2108011] }],
  [21080111, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B+10", bases: [2108011] }],
  [21080112, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B+80", bases: [2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011, 2108011] }],
  [21080113, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B+50", bases: [2108011, 2108011, 2108011, 2108011, 2108011] }],
  [21080120, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B-10", bases: [2108012] }],
  [21080130, { name: "\u4EC5\u7CBE\u7075\u80FD\u8017+1", bases: [2108013] }],
  [21080140, { name: "\u4EC5\u7CBE\u7075\u80FD\u8017-1", bases: [2108014] }],
  [21080150, { name: "\u4EC5\u7CBE\u7075\u8FDE\u51FB\u6570+1", bases: [2108015] }],
  [21080151, { name: "\u81EA\u7531\u98D8", bases: [2108015] }],
  [21080152, { name: "\u4EC5\u7CBE\u7075\u8FDE\u51FB\u6570+3", bases: [2108015, 2108015, 2108015] }],
  [21080160, { name: "\u4EC5\u7CBE\u7075\u8FDE\u51FB\u6570-1", bases: [2108016] }],
  [21080170, { name: "\u4EC5\u7CBE\u7075\u5148\u5236+1", bases: [2108017] }],
  [21080171, { name: "\u91CE\u6027\u611F\u5B98", bases: [2108017] }],
  [21080172, { name: "\u4EC5\u7CBE\u7075\u5148\u5236+1", bases: [2001079] }],
  [21080173, { name: "\u4EC5\u7CBE\u7075\u5148\u5236+1", bases: [2001079] }],
  [21080174, { name: "\u5148\u624B", bases: [2108017] }],
  [21080180, { name: "\u4EC5\u7CBE\u7075\u5148\u5236-1", bases: [2108018] }],
  [21080181, { name: "\u5148\u624B\u964D\u4F4E", bases: [2108018] }],
  [21080190, { name: "\u4EC5\u7CBE\u7075\u8FDE\u7EED\u91CA\u653E\u6B21\u6570+1", bases: [2108019] }],
  [21080200, { name: "\u4EC5\u7CBE\u7075\u8FDE\u7EED\u91CA\u653E\u6B21\u6570-1", bases: [2108020] }],
  [21080210, { name: "\u4EC5\u6280\u80FD\u8FDE\u51FB\u6570\u7FFB\u500D", bases: [2108021] }],
  [21080220, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B\u7FFB\u500D", bases: [2108022] }],
  [21080230, { name: "\u4EC5\u7CBE\u7075\u5A01\u529B\u63D0\u9AD810%", bases: [2108023] }],
  [21090010, { name: "\u6EA2\u51FA\u6062\u590D\u7ED9\u573A\u4E0B\u7CBE\u7075", bases: [2109001] }],
  [21100010, { name: "\u661F\u9668\u4E0D\u51CF\u5C11\u5C42\u6570", bases: [2110001] }],
  [21100011, { name: "\u5B88\u671B\u661F", bases: [2110001] }],
  [21100012, { name: "\u89C4\u5219--\u661F\u9668\u88AB\u89E6\u53D1\u65F6\uFF0C\u4E0D\u6D88\u8017\u5C42\u6570", bases: [2110001] }],
  [21110010, { name: "\u7164\u6E23\u8349", bases: [2111001] }],
  [21110020, { name: "\u70DF\u82B1\u4F2F\u7235", bases: [2111002] }],
  [21120010, { name: "\u63A9\u62A4", bases: [2112001] }],
  [21130010, { name: "6\u56DE\u5408\u540E\u590D\u6D3B", bases: [2113001] }],
  [21140010, { name: "\u63D0\u9AD8\u4E0A\u9650", bases: [2114001] }],
  [21140011, { name: "\u63D0\u9AD8\u4E0A\u9650", bases: [2114001] }],
  [21140012, { name: "\u63D0\u9AD8\u4E0A\u9650", bases: [2114001] }],
  [21150010, { name: "\u4F20\u52A8", bases: [2115001] }],
  [21160010, { name: "\u5168\u4F20\u52A8", bases: [2116001] }],
  [21170010, { name: "1\u53F7\u4F4D\u7F6E\u5A01\u529B+90", bases: [2117001] }],
  [21170020, { name: "1\u53F7\u4F4D\u7F6E\u80FD\u8017-2", bases: [2117002] }],
  [21170030, { name: "X\u4F4D\u5A01\u529B\u52A010X", bases: [2117003, 2117004, 2117005, 2117006] }],
  [21170070, { name: "1\u53F7\u4F4D\u7F6E\u5A01\u529B+60", bases: [2117007] }],
  [21170080, { name: "3\u53F7\u4F4D\u7F6E\u5A01\u529B+40", bases: [2117008] }],
  [21170090, { name: "1\u53F7\u4F4D\u7F6E\u8FDE\u51FB+1", bases: [2117009] }],
  [21170100, { name: "3\u53F7\u4F4D\u7F6E\u8FDE\u51FB+1", bases: [2117010] }],
  [21170110, { name: "1\u53F7\u4F4D\u7F6E\u5A01\u529B+30", bases: [2117011] }],
  [21170120, { name: "3\u53F7\u4F4D\u7F6E\u8FDE\u51FB+30", bases: [2117012] }],
  [21170130, { name: "1\u53F7\u4F4D\u7F6E\u80FD\u8017-2", bases: [2117013] }],
  [21170140, { name: "1\u53F7\u4F4D\u7F6E\u80FD\u8017-2", bases: [2117014] }],
  [21180010, { name: "\u5F52\u4F4D", bases: [2118001] }],
  [21190010, { name: "1\u53F7\u4F4D\u6280\u80FD\u9996\u6B21\u91CA\u653E\u65F6\u5A01\u529B+", bases: [2119001] }],
  [21190020, { name: "4\u53F7\u4F4D\u6280\u80FD\u9996\u6B21\u91CA\u653E\u65F6\u80FD\u8017-", bases: [2119002] }],
  [21200010, { name: "\u4E24\u4FA7\u6280\u80FD\u80FD\u8017-1", bases: [2120001] }],
  [21210010, { name: "\u6D4B\u8BD5121", bases: [2121001] }],
  [21210020, { name: "\u6D4B\u8BD5121", bases: [2121002] }],
  [21210030, { name: "\u517B\u5206\u6C72\u53D6\uFF1A\u6BCF\u5931\u53BB1\u70B9\u80FD\u91CF\uFF0C\u83B7\u5F971\u5C42\u7A7A\u6807\u8BB0", bases: [2121003] }],
  [21210040, { name: "\u89C4\u5219--\u603B\u80FD\u8017\u589E\u52A0\u65F6\u653B\u51FB\u964D\u4F4E\uFF0C\u80FD\u8017\u964D\u4F4E\u65F6\uFF0C\u653B\u51FB\u589E\u52A0", bases: [2121004] }],
  [21210060, { name: "\u5931\u53BB\u80FD\u91CF\u65F6\u7ED9\u654C\u65B9\u4E00\u4E2A\u68C0\u6D4B\u871C\u679C\u7075\u6807\u8BB0\u6548\u679C", bases: [2121006] }],
  [21210070, { name: "\u5931\u53BB\u80FD\u91CF\u65F6\u654C\u65B9\u5931\u53BB\u7B49\u91CF\u80FD\u91CF", bases: [2121007] }],
  [21240010, { name: "\u5669\u68A6\u62A4\u76FE\u4E13\u7528\u4FDD\u7559\u5669\u68A6\u6548\u679C", bases: [2124001] }],
  [21260020, { name: "\u4E34\u65F6\u51C0\u5316\u6307\u5F15", bases: [2126002] }],
  [21270010, { name: "\u6D4B\u8BD5-\u4EB2\u5BC6\u633A\u4F4F", bases: [2127001] }],
  [21270011, { name: "\u6D4B\u8BD5-\u4EB2\u5BC6\u633A\u4F4F", bases: [2127001] }],
  [21280010, { name: "\u6D4B\u8BD5-\u4EB2\u5BC6\u66B4\u51FB", bases: [2128001] }],
  [21290010, { name: "\u5267\u60C5-\u5C55\u793A\u5171\u9E23\u9B54\u6CD5", bases: [2129001] }],
  [21300010, { name: "\u9884\u8B66", bases: [2130001] }],
  [21300020, { name: "\u9884\u8B66\u9996\u9886", bases: [2130002] }],
  [21300030, { name: "\u9884\u8B66\u72D0\u7374", bases: [2130003] }],
  [21310010, { name: "\u6148\u60B2\u4E3A\u6000", bases: [2131001] }],
  [21320010, { name: "\u968F\u673A", bases: [2132001] }],
  [21320020, { name: "\u968F\u673A", bases: [2132002] }],
  [21320030, { name: "\u968F\u673A", bases: [2132003] }],
  [21330010, { name: "\u4E0A\u5CB8\u86D9", bases: [2133001, 2133002] }],
  [21340010, { name: "\u5206\u6BB5\u8840\u91CF", bases: [2134001] }],
  [21350010, { name: "\u6025\u6027\u5B50", bases: [2135001] }],
  [21360010, { name: "\u65E0\u9650\u840C\u5316", bases: [2136001] }],
  [21360020, { name: "\u840C\u5316\u4E0D\u964D\u4F4E\u79CD\u65CF\u8D44\u8D28", bases: [2136002] }],
  [21380010, { name: "\u5C0F\u51491\u6DF3\u6734", bases: [2138001] }],
  [21380020, { name: "\u5C0F\u51492\u6DF3\u6734", bases: [2138002] }],
  [21380030, { name: "\u6C34\u661F\u9F99\u5F26\u6280\u80FD1_\u6548\u679C1", bases: [2138003] }],
  [21380040, { name: "\u6C34\u661F\u9F99\u5F26\u6280\u80FD1_\u6548\u679C2", bases: [2138004] }],
  [21380050, { name: "\u7A7A\u7075\u6597\u58EB\u6280\u80FD1", bases: [2138005] }],
  [21390010, { name: "\u7EAF\u51C0", bases: [2139001] }],
  [21400010, { name: "\u5267\u60C5-\u6355\u6349\u63D0\u793A", bases: [2140001] }],
  [21410010, { name: "\u80FD\u8017\u53D8\u5316\u6548\u7387\u7FFB\u500D", bases: [2141001] }],
  [21420010, { name: "\u8D85\u7EA7\u7CD6\u679C", bases: [2142001] }],
  [21420020, { name: "\u68C0\u6D4B\u80FD\u5426\u7EE7\u7EED\u840C\u5316", bases: [2142002] }],
  [21420030, { name: "\u793A\u5F31", bases: [2142003] }],
  [21420040, { name: "\u8D64\u5B50\u4E4B\u5FC3", bases: [2142004] }],
  [21420050, { name: "\u751C\u5FC3\u7EED\u822A", bases: [2142005] }],
  [21420060, { name: "\u751C\u5FC3\u7EED\u822A", bases: [2142006] }],
  [21420070, { name: "\u6492\u5A07", bases: [2142007] }],
  [21430010, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143001, 2143002, 2143003, 2143004, 2143005, 2143006, 2143007, 2143008, 2143009, 2143010, 2143011, 2143012] }],
  [21430020, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143002] }],
  [21430030, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143003] }],
  [21430040, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143004] }],
  [21430050, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143005] }],
  [21430060, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143006] }],
  [21430070, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143007] }],
  [21430080, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143008] }],
  [21430090, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143009] }],
  [21430100, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143010] }],
  [21430110, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143011] }],
  [21430120, { name: "\u6539\u53D8\u8D4B\u4E88\u5370\u8BB0\u9CA4\u62C9\u9CD0", bases: [2143012] }],
  [29990001, { name: "\u5149\u7CFB\u9053\u5177", bases: [2001155, 2001156, 2042012] }],
  [29990002, { name: "\u7FFC\u7CFB\u9053\u5177", bases: [2001157] }],
  [29990003, { name: "\u8349\u7CFB\u9053\u5177", bases: [2046022, 2046023] }],
  [29990004, { name: "\u51B0\u7CFB\u9053\u5177", bases: [2001153, 2001154, 2042011] }],
  [29990005, { name: "\u6C34\u7CFB\u9053\u5177", bases: [2021008] }],
  [29990006, { name: "\u5267\u60C5\u9053\u5177--\u6C34\u7CFB\u9053\u51772", bases: [2021009] }],
  [29990071, { name: "\u7075\u9B42\u4E4B\u6CB3\u7C92\u5B50", bases: [2900049] }],
  [29990550, { name: "\u4F18\u5316buff55", bases: [2999055] }],
  [29990850, { name: "\u4F18\u5316buff85", bases: [2999085] }],
  [29990890, { name: "\u65B0\u589Ebuff89", bases: [2999089] }],
  [29990900, { name: "\u65B0\u589Ebuff90", bases: [2999090] }],
  [29990910, { name: "\u65B0\u589Ebuff91", bases: [2999091] }],
  [29990920, { name: "\u65B0\u589Ebuff92", bases: [2999092] }],
  [29990940, { name: "\u65B0\u589EBRT", bases: [2999094] }],
  [29990950, { name: "\u901A\u7528\u6280\u80FD-1", bases: [2999095] }],
  [29990970, { name: "\u901A\u7528\u6280\u80FD1", bases: [2999097] }],
  [29990980, { name: "\u901A\u7528\u6280\u80FD2", bases: [2999098] }],
  [29990990, { name: "\u901A\u7528\u6280\u80FD3", bases: [2999099] }],
  [29991e3, { name: "\u65B0\u589Ebuff94", bases: [2999100] }],
  [29991010, { name: "\u65B0\u589Ebuff95", bases: [2999101] }],
  [29991251, { name: "\u65B0\u589Ebuff95", bases: [2125001] }],
  [29991261, { name: "\u65B0\u589Ebuff95", bases: [2126001] }],
  [8e7, { name: "\u6BD2\u817A", bases: [3000002] }]
]);

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/bind.js
function bind(fn, thisArg) {
  return function wrap() {
    return fn.apply(thisArg, arguments);
  };
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/utils.js
var { toString } = Object.prototype;
var { getPrototypeOf } = Object;
var { iterator, toStringTag } = Symbol;
var hasOwnProperty = (({ hasOwnProperty: hasOwnProperty2 }) => (obj, prop) => hasOwnProperty2.call(obj, prop))(Object.prototype);
var isUnsafeObjectKey = (prop) => typeof prop === "string" && (prop === "__proto__" || prop === "constructor" || prop === "prototype");
var isPrototypeBoundary = (obj, prototype2, source) => obj === Object.prototype || !source && prototype2 === null;
var isSafeAndFullyMutable = (obj) => {
  if (!Object.isExtensible(obj)) {
    return false;
  }
  const props = Object.getOwnPropertyNames(obj);
  if (Object.getOwnPropertySymbols) {
    props.push(...Object.getOwnPropertySymbols(obj));
  }
  return props.every((prop) => {
    if (isUnsafeObjectKey(prop)) {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(obj, prop);
    return !!descriptor && descriptor.configurable && descriptor.writable === true;
  });
};
var hasOwnInPrototypeChain = (thing, prop) => {
  let obj = thing;
  const seen = [];
  while (obj != null) {
    if (seen.indexOf(obj) !== -1) {
      return false;
    }
    seen.push(obj);
    const prototype2 = getPrototypeOf(obj);
    if (isPrototypeBoundary(obj, prototype2, obj === thing)) {
      return false;
    }
    if (hasOwnProperty(obj, prop)) {
      return true;
    }
    obj = prototype2;
  }
  return false;
};
var getSafeProp = (obj, prop) => obj != null && hasOwnInPrototypeChain(obj, prop) ? obj[prop] : void 0;
var toSafeFlatObject = (thing) => {
  if (thing == null || typeof thing !== "object" && typeof thing !== "function") {
    return thing;
  }
  const sourcePrototype = getPrototypeOf(thing);
  if (sourcePrototype === null && isSafeAndFullyMutable(thing)) {
    return thing;
  }
  const result = /* @__PURE__ */ Object.create(null);
  const merged = /* @__PURE__ */ Object.create(null);
  const seen = [];
  let current2 = thing;
  while (current2 != null) {
    if (seen.indexOf(current2) !== -1) {
      break;
    }
    seen.push(current2);
    const prototype2 = current2 === thing ? sourcePrototype : getPrototypeOf(current2);
    if (isPrototypeBoundary(current2, prototype2, current2 === thing)) {
      break;
    }
    const props = Object.getOwnPropertyNames(current2);
    if (Object.getOwnPropertySymbols) {
      props.push(...Object.getOwnPropertySymbols(current2));
    }
    for (const prop of props) {
      if (isUnsafeObjectKey(prop)) {
        continue;
      }
      if (!hasOwnProperty(merged, prop)) {
        result[prop] = thing[prop];
        merged[prop] = true;
      }
    }
    current2 = prototype2;
  }
  return result;
};
var kindOf = /* @__PURE__ */ ((cache) => (thing) => {
  const str = toString.call(thing);
  return cache[str] || (cache[str] = str.slice(8, -1).toLowerCase());
})(/* @__PURE__ */ Object.create(null));
var kindOfTest = (type) => {
  type = type.toLowerCase();
  return (thing) => kindOf(thing) === type;
};
var typeOfTest = (type) => (thing) => typeof thing === type;
var { isArray } = Array;
var isUndefined = typeOfTest("undefined");
function isBuffer(val) {
  return val !== null && !isUndefined(val) && val.constructor !== null && !isUndefined(val.constructor) && isFunction(val.constructor.isBuffer) && val.constructor.isBuffer(val);
}
var isArrayBuffer = kindOfTest("ArrayBuffer");
function isArrayBufferView(val) {
  let result;
  if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView) {
    result = ArrayBuffer.isView(val);
  } else {
    result = val && val.buffer && isArrayBuffer(val.buffer);
  }
  return result;
}
var isString = typeOfTest("string");
var isFunction = typeOfTest("function");
var isNumber = typeOfTest("number");
var isObject = (thing) => thing !== null && typeof thing === "object";
var isBoolean = (thing) => thing === true || thing === false;
var isPlainObject = (val) => {
  if (!isObject(val)) {
    return false;
  }
  const prototype2 = getPrototypeOf(val);
  return (prototype2 === null || prototype2 === Object.prototype || getPrototypeOf(prototype2) === null) && // Treat safe own/inherited Symbol.toStringTag or Symbol.iterator members as
  // evidence the value is tagged/iterable, while ignoring members reachable
  // only through shared or terminal prototype boundaries.
  !hasOwnInPrototypeChain(val, toStringTag) && !hasOwnInPrototypeChain(val, iterator);
};
var isEmptyObject = (val) => {
  if (!isObject(val) || isBuffer(val)) {
    return false;
  }
  try {
    return Object.keys(val).length === 0 && Object.getPrototypeOf(val) === Object.prototype;
  } catch (e) {
    return false;
  }
};
var isDate = kindOfTest("Date");
var isFile = kindOfTest("File");
var isReactNativeBlob = (value) => {
  return !!(value && typeof value.uri !== "undefined");
};
var isReactNative = (formData) => formData && typeof formData.getParts !== "undefined";
var isBlob = kindOfTest("Blob");
var isFileList = kindOfTest("FileList");
var isSet = kindOfTest("Set");
var isStream = (val) => isObject(val) && isFunction(val.pipe);
function getGlobal() {
  if (typeof globalThis !== "undefined") return globalThis;
  if (typeof self !== "undefined") return self;
  if (typeof window !== "undefined") return window;
  if (typeof global !== "undefined") return global;
  return {};
}
var G = getGlobal();
var FormDataCtor = typeof G.FormData !== "undefined" ? G.FormData : void 0;
var isFormData = (thing) => {
  if (!thing) return false;
  if (FormDataCtor && thing instanceof FormDataCtor) return true;
  const proto = getPrototypeOf(thing);
  if (!proto || proto === Object.prototype) return false;
  if (!isFunction(thing.append)) return false;
  const kind = kindOf(thing);
  return kind === "formdata" || // detect form-data instance
  kind === "object" && isFunction(thing.toString) && thing.toString() === "[object FormData]";
};
var isURLSearchParams = kindOfTest("URLSearchParams");
var [isReadableStream, isRequest, isResponse, isHeaders] = [
  "ReadableStream",
  "Request",
  "Response",
  "Headers"
].map(kindOfTest);
var trim = (str) => {
  return str.trim ? str.trim() : str.replace(/^[\s\uFEFF\xA0]+|[\s\uFEFF\xA0]+$/g, "");
};
function forEach(obj, fn, { allOwnKeys = false } = {}) {
  if (obj === null || typeof obj === "undefined") {
    return;
  }
  let i;
  let l;
  if (typeof obj !== "object") {
    obj = [obj];
  }
  if (isArray(obj)) {
    for (i = 0, l = obj.length; i < l; i++) {
      fn.call(null, obj[i], i, obj);
    }
  } else {
    if (isBuffer(obj)) {
      return;
    }
    const keys = allOwnKeys ? Object.getOwnPropertyNames(obj) : Object.keys(obj);
    const len = keys.length;
    let key;
    for (i = 0; i < len; i++) {
      key = keys[i];
      fn.call(null, obj[key], key, obj);
    }
  }
}
function findKey(obj, key) {
  if (isBuffer(obj)) {
    return null;
  }
  key = key.toLowerCase();
  const keys = Object.keys(obj);
  let i = keys.length;
  let _key;
  while (i-- > 0) {
    _key = keys[i];
    if (key === _key.toLowerCase()) {
      return _key;
    }
  }
  return null;
}
var _global = (() => {
  if (typeof globalThis !== "undefined") return globalThis;
  return typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : global;
})();
var isContextDefined = (context) => !isUndefined(context) && context !== _global;
function merge(...objs) {
  const { caseless, skipUndefined } = isContextDefined(this) && this || {};
  const result = {};
  const assignValue = (val, key) => {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return;
    }
    const targetKey = caseless && typeof key === "string" && findKey(result, key) || key;
    const existing = hasOwnProperty(result, targetKey) ? result[targetKey] : void 0;
    if (isPlainObject(existing) && isPlainObject(val)) {
      result[targetKey] = merge(existing, val);
    } else if (isPlainObject(val)) {
      result[targetKey] = merge({}, val);
    } else if (isArray(val)) {
      result[targetKey] = val.slice();
    } else if (!skipUndefined || !isUndefined(val)) {
      result[targetKey] = val;
    }
  };
  for (let i = 0, l = objs.length; i < l; i++) {
    const source = objs[i];
    if (!source || isBuffer(source)) {
      continue;
    }
    forEach(source, assignValue);
    if (typeof source !== "object" || isArray(source)) {
      continue;
    }
    const symbols = Object.getOwnPropertySymbols(source);
    for (let j = 0; j < symbols.length; j++) {
      const symbol = symbols[j];
      if (propertyIsEnumerable.call(source, symbol)) {
        assignValue(source[symbol], symbol);
      }
    }
  }
  return result;
}
var extend = (a, b, thisArg, { allOwnKeys } = {}) => {
  forEach(
    b,
    (val, key) => {
      if (thisArg && isFunction(val)) {
        Object.defineProperty(a, key, {
          // Null-proto descriptor so a polluted Object.prototype.get cannot
          // hijack defineProperty's accessor-vs-data resolution.
          __proto__: null,
          value: bind(val, thisArg),
          writable: true,
          enumerable: true,
          configurable: true
        });
      } else {
        Object.defineProperty(a, key, {
          __proto__: null,
          value: val,
          writable: true,
          enumerable: true,
          configurable: true
        });
      }
    },
    { allOwnKeys }
  );
  return a;
};
var stripBOM = (content) => {
  if (content.charCodeAt(0) === 65279) {
    content = content.slice(1);
  }
  return content;
};
var inherits = (constructor, superConstructor, props, descriptors) => {
  constructor.prototype = Object.create(superConstructor.prototype, descriptors);
  Object.defineProperty(constructor.prototype, "constructor", {
    __proto__: null,
    value: constructor,
    writable: true,
    enumerable: false,
    configurable: true
  });
  Object.defineProperty(constructor, "super", {
    __proto__: null,
    value: superConstructor.prototype
  });
  props && Object.assign(constructor.prototype, props);
};
var toFlatObject = (sourceObj, destObj, filter2, propFilter) => {
  let props;
  let i;
  let prop;
  const merged = {};
  destObj = destObj || {};
  if (sourceObj == null) return destObj;
  do {
    props = Object.getOwnPropertyNames(sourceObj);
    i = props.length;
    while (i-- > 0) {
      prop = props[i];
      if ((!propFilter || propFilter(prop, sourceObj, destObj)) && !merged[prop]) {
        destObj[prop] = sourceObj[prop];
        merged[prop] = true;
      }
    }
    sourceObj = filter2 !== false && getPrototypeOf(sourceObj);
  } while (sourceObj && (!filter2 || filter2(sourceObj, destObj)) && sourceObj !== Object.prototype);
  return destObj;
};
var endsWith = (str, searchString, position) => {
  str = String(str);
  if (position === void 0 || position > str.length) {
    position = str.length;
  }
  position -= searchString.length;
  const lastIndex = str.indexOf(searchString, position);
  return lastIndex !== -1 && lastIndex === position;
};
var toArray = (thing) => {
  if (!thing) return null;
  if (isArray(thing)) return thing;
  let i = thing.length;
  if (!isNumber(i)) return null;
  const arr = new Array(i);
  while (i-- > 0) {
    arr[i] = thing[i];
  }
  return arr;
};
var isTypedArray = /* @__PURE__ */ ((TypedArray) => {
  return (thing) => {
    return TypedArray && thing instanceof TypedArray;
  };
})(typeof Uint8Array !== "undefined" && getPrototypeOf(Uint8Array));
var forEachEntry = (obj, fn) => {
  const generator = obj && obj[iterator];
  const _iterator = generator.call(obj);
  let result;
  while ((result = _iterator.next()) && !result.done) {
    const pair = result.value;
    fn.call(obj, pair[0], pair[1]);
  }
};
var matchAll = (regExp, str) => {
  let matches;
  const arr = [];
  while ((matches = regExp.exec(str)) !== null) {
    arr.push(matches);
  }
  return arr;
};
var isHTMLForm = kindOfTest("HTMLFormElement");
var toCamelCase = (str) => {
  return str.toLowerCase().replace(/[-_\s]([a-z\d])(\w*)/g, function replacer(m, p1, p2) {
    return p1.toUpperCase() + p2;
  });
};
var { propertyIsEnumerable } = Object.prototype;
var isRegExp = kindOfTest("RegExp");
var reduceDescriptors = (obj, reducer) => {
  const descriptors = Object.getOwnPropertyDescriptors(obj);
  const reducedDescriptors = {};
  forEach(descriptors, (descriptor, name) => {
    let ret;
    if ((ret = reducer(descriptor, name, obj)) !== false) {
      reducedDescriptors[name] = ret || descriptor;
    }
  });
  Object.defineProperties(obj, reducedDescriptors);
};
var freezeMethods = (obj) => {
  reduceDescriptors(obj, (descriptor, name) => {
    if (isFunction(obj) && ["arguments", "caller", "callee"].includes(name)) {
      return false;
    }
    const value = obj[name];
    if (!isFunction(value)) return;
    descriptor.enumerable = false;
    if ("writable" in descriptor) {
      descriptor.writable = false;
      return;
    }
    if (!descriptor.set) {
      descriptor.set = () => {
        throw Error("Can not rewrite read-only method '" + name + "'");
      };
    }
  });
};
var toObjectSet = (arrayOrString, delimiter) => {
  const obj = {};
  const define = (arr) => {
    arr.forEach((value) => {
      obj[value] = true;
    });
  };
  isArray(arrayOrString) ? define(arrayOrString) : define(String(arrayOrString).split(delimiter));
  return obj;
};
var noop = () => {
};
var toFiniteNumber = (value, defaultValue) => {
  return value != null && Number.isFinite(value = +value) ? value : defaultValue;
};
function isSpecCompliantForm(thing) {
  return !!(thing && isFunction(thing.append) && thing[toStringTag] === "FormData" && thing[iterator]);
}
var toJSONObject = (obj) => {
  const visited = /* @__PURE__ */ new WeakSet();
  const visit = (source) => {
    if (isObject(source)) {
      if (visited.has(source)) {
        return;
      }
      if (isBuffer(source)) {
        return source;
      }
      if (!("toJSON" in source)) {
        visited.add(source);
        let target;
        if (isSet(source)) {
          target = [];
          for (const value of source) {
            const reducedValue = visit(value);
            !isUndefined(reducedValue) && target.push(reducedValue);
          }
        } else {
          target = isArray(source) ? [] : {};
          forEach(source, (value, key) => {
            const reducedValue = visit(value);
            !isUndefined(reducedValue) && (target[key] = reducedValue);
          });
        }
        visited.delete(source);
        return target;
      }
    }
    return source;
  };
  return visit(obj);
};
var isAsyncFn = kindOfTest("AsyncFunction");
var isThenable = (thing) => thing && (isObject(thing) || isFunction(thing)) && isFunction(thing.then) && isFunction(thing.catch);
var _setImmediate = ((setImmediateSupported, postMessageSupported) => {
  if (setImmediateSupported) {
    return setImmediate;
  }
  return postMessageSupported ? ((token, callbacks) => {
    _global.addEventListener(
      "message",
      ({ source, data }) => {
        if (source === _global && data === token) {
          callbacks.length && callbacks.shift()();
        }
      },
      false
    );
    return (cb) => {
      callbacks.push(cb);
      _global.postMessage(token, "*");
    };
  })(`axios@${Math.random()}`, []) : (cb) => setTimeout(cb);
})(typeof setImmediate === "function", isFunction(_global.postMessage));
var asap = typeof queueMicrotask !== "undefined" ? queueMicrotask.bind(_global) : typeof process !== "undefined" && process.nextTick || _setImmediate;
var isIterable = (thing) => thing != null && isFunction(thing[iterator]);
var isSafeIterable = (thing) => thing != null && hasOwnInPrototypeChain(thing, iterator) && isIterable(thing);
var utils_default = {
  isArray,
  isArrayBuffer,
  isBuffer,
  isFormData,
  isArrayBufferView,
  isString,
  isNumber,
  isBoolean,
  isObject,
  isPlainObject,
  isEmptyObject,
  isReadableStream,
  isRequest,
  isResponse,
  isHeaders,
  isUndefined,
  isDate,
  isFile,
  isReactNativeBlob,
  isReactNative,
  isBlob,
  isRegExp,
  isFunction,
  isStream,
  isURLSearchParams,
  isTypedArray,
  isFileList,
  forEach,
  merge,
  extend,
  trim,
  stripBOM,
  inherits,
  toFlatObject,
  kindOf,
  kindOfTest,
  endsWith,
  toArray,
  forEachEntry,
  matchAll,
  isHTMLForm,
  hasOwnProperty,
  hasOwnProp: hasOwnProperty,
  // an alias to avoid ESLint no-prototype-builtins detection
  hasOwnInPrototypeChain,
  getSafeProp,
  toSafeFlatObject,
  reduceDescriptors,
  freezeMethods,
  toObjectSet,
  toCamelCase,
  noop,
  toFiniteNumber,
  findKey,
  global: _global,
  isContextDefined,
  isSpecCompliantForm,
  toJSONObject,
  isAsyncFn,
  isThenable,
  setImmediate: _setImmediate,
  asap,
  isIterable,
  isSafeIterable
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/parseHeaders.js
var ignoreDuplicateOf = utils_default.toObjectSet([
  "age",
  "authorization",
  "content-length",
  "content-type",
  "etag",
  "expires",
  "from",
  "host",
  "if-modified-since",
  "if-unmodified-since",
  "last-modified",
  "location",
  "max-forwards",
  "proxy-authorization",
  "referer",
  "retry-after",
  "user-agent"
]);
var parseHeaders_default = (rawHeaders) => {
  const parsed = {};
  let key;
  let val;
  let i;
  rawHeaders && rawHeaders.split("\n").forEach(function parser(line) {
    i = line.indexOf(":");
    key = line.substring(0, i).trim().toLowerCase();
    val = line.substring(i + 1).trim();
    const hasKey = utils_default.hasOwnProp(parsed, key);
    if (!key || hasKey && utils_default.hasOwnProp(ignoreDuplicateOf, key)) {
      return;
    }
    if (key === "set-cookie") {
      if (hasKey) {
        parsed[key].push(val);
      } else {
        parsed[key] = [val];
      }
    } else {
      parsed[key] = hasKey ? parsed[key] + ", " + val : val;
    }
  });
  return parsed;
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/sanitizeHeaderValue.js
function trimSPorHTAB(str) {
  let start = 0;
  let end = str.length;
  while (start < end) {
    const code = str.charCodeAt(start);
    if (code !== 9 && code !== 32) {
      break;
    }
    start += 1;
  }
  while (end > start) {
    const code = str.charCodeAt(end - 1);
    if (code !== 9 && code !== 32) {
      break;
    }
    end -= 1;
  }
  return start === 0 && end === str.length ? str : str.slice(start, end);
}
var INVALID_UNICODE_HEADER_VALUE_CHARS = new RegExp("[\\u0000-\\u0008\\u000a-\\u001f\\u007f]+", "g");
var INVALID_BYTE_STRING_HEADER_VALUE_CHARS = new RegExp("[^\\u0009\\u0020-\\u007e\\u0080-\\u00ff]+", "g");
function sanitizeValue(value, invalidChars) {
  if (utils_default.isArray(value)) {
    return value.map((item) => sanitizeValue(item, invalidChars));
  }
  return trimSPorHTAB(String(value).replace(invalidChars, ""));
}
var sanitizeHeaderValue = (value) => sanitizeValue(value, INVALID_UNICODE_HEADER_VALUE_CHARS);
var sanitizeByteStringHeaderValue = (value) => sanitizeValue(value, INVALID_BYTE_STRING_HEADER_VALUE_CHARS);
function toByteStringHeaderObject(headers) {
  const byteStringHeaders = /* @__PURE__ */ Object.create(null);
  utils_default.forEach(headers.toJSON(), (value, header) => {
    byteStringHeaders[header] = sanitizeByteStringHeaderValue(value);
  });
  return byteStringHeaders;
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/AxiosHeaders.js
var $internals = Symbol("internals");
function normalizeHeader(header) {
  return header && String(header).trim().toLowerCase();
}
function normalizeValue(value) {
  if (value === false || value == null) {
    return value;
  }
  return utils_default.isArray(value) ? value.map(normalizeValue) : sanitizeHeaderValue(String(value));
}
function parseTokens(str) {
  const tokens = /* @__PURE__ */ Object.create(null);
  const tokensRE = /([^\s,;=]+)\s*(?:=\s*([^,;]+))?/g;
  let match;
  while (match = tokensRE.exec(str)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}
var parameterNameRE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
function trimOWS(value) {
  let start = 0;
  let end = value.length;
  while (start < end) {
    const code = value.charCodeAt(start);
    if (code !== 9 && code !== 32) {
      break;
    }
    start += 1;
  }
  while (end > start) {
    const code = value.charCodeAt(end - 1);
    if (code !== 9 && code !== 32) {
      break;
    }
    end -= 1;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}
function decodeQuotedString(value) {
  const last = value.length - 1;
  if (last < 1 || value.charCodeAt(0) !== 34 || value.charCodeAt(last) !== 34) {
    return value;
  }
  let decoded = "";
  for (let i = 1; i < last; i++) {
    const code = value.charCodeAt(i);
    if (code === 34) {
      return value;
    }
    if (code === 92) {
      i += 1;
      if (i >= last) {
        return value;
      }
    }
    decoded += value[i];
  }
  return decoded;
}
function parseParameters(value) {
  const parameters = /* @__PURE__ */ Object.create(null);
  const str = String(value);
  let start = 0;
  let quoted = false;
  let escaped = false;
  function parseParameter(end) {
    const part = trimOWS(str.slice(start, end));
    const equals = part.indexOf("=");
    if (equals < 1) {
      return;
    }
    const name = trimOWS(part.slice(0, equals));
    if (!parameterNameRE.test(name)) {
      return;
    }
    const normalizedName = name.toLowerCase();
    if (normalizedName === "__proto__" || normalizedName === "constructor" || normalizedName === "prototype") {
      return;
    }
    const parameterValue = trimOWS(part.slice(equals + 1));
    parameters[normalizedName] = decodeQuotedString(parameterValue);
  }
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (code === 92) {
        escaped = true;
      } else if (code === 34) {
        quoted = false;
      }
    } else if (code === 34) {
      quoted = true;
    } else if (code === 44 || code === 59) {
      parseParameter(i);
      start = i + 1;
    }
  }
  parseParameter(str.length);
  return parameters;
}
var isValidHeaderName = (str) => /^[-_a-zA-Z0-9^`|~,!#$%&'*+.]+$/.test(str.trim());
function matchHeaderValue(context, value, header, filter2, isHeaderNameFilter) {
  if (utils_default.isFunction(filter2)) {
    return filter2.call(this, value, header);
  }
  if (isHeaderNameFilter) {
    value = header;
  }
  if (!utils_default.isString(value)) return;
  if (utils_default.isString(filter2)) {
    return value.indexOf(filter2) !== -1;
  }
  if (utils_default.isRegExp(filter2)) {
    return filter2.test(value);
  }
}
function formatHeader(header) {
  return header.trim().toLowerCase().replace(/([a-z\d])(\w*)/g, (w, char, str) => {
    return char.toUpperCase() + str;
  });
}
function buildAccessors(obj, header) {
  const accessorName = utils_default.toCamelCase(" " + header);
  ["get", "set", "has"].forEach((methodName) => {
    Object.defineProperty(obj, methodName + accessorName, {
      // Null-proto descriptor so a polluted Object.prototype.get cannot turn
      // this data descriptor into an accessor descriptor on the way in.
      __proto__: null,
      value: function(arg1, arg2, arg3) {
        return this[methodName].call(this, header, arg1, arg2, arg3);
      },
      configurable: true
    });
  });
}
var AxiosHeaders = class {
  constructor(headers) {
    headers && this.set(headers);
  }
  set(header, valueOrRewrite, rewrite) {
    const self2 = this;
    function setHeader(_value, _header, _rewrite) {
      const lHeader = normalizeHeader(_header);
      if (!lHeader) {
        return;
      }
      const key = utils_default.findKey(self2, lHeader);
      if (!key || self2[key] === void 0 || _rewrite === true || _rewrite === void 0 && self2[key] !== false) {
        self2[key || _header] = normalizeValue(_value);
      }
    }
    const setHeaders = (headers, _rewrite) => utils_default.forEach(headers, (_value, _header) => setHeader(_value, _header, _rewrite));
    if (utils_default.isPlainObject(header) || header instanceof this.constructor) {
      setHeaders(header, valueOrRewrite);
    } else if (utils_default.isString(header) && (header = header.trim()) && !isValidHeaderName(header)) {
      setHeaders(parseHeaders_default(header), valueOrRewrite);
    } else if (utils_default.isObject(header) && utils_default.isSafeIterable(header)) {
      let obj = /* @__PURE__ */ Object.create(null), dest, key;
      for (const entry of header) {
        if (!utils_default.isArray(entry)) {
          throw new TypeError("Object iterator must return a key-value pair");
        }
        key = entry[0];
        if (utils_default.hasOwnProp(obj, key)) {
          dest = obj[key];
          obj[key] = utils_default.isArray(dest) ? [...dest, entry[1]] : [dest, entry[1]];
        } else {
          obj[key] = entry[1];
        }
      }
      setHeaders(obj, valueOrRewrite);
    } else {
      header != null && setHeader(valueOrRewrite, header, rewrite);
    }
    return this;
  }
  get(header, parser) {
    header = normalizeHeader(header);
    if (header) {
      const key = utils_default.findKey(this, header);
      if (key) {
        const value = this[key];
        if (!parser) {
          return value;
        }
        if (parser === true) {
          return parseTokens(value);
        }
        if (utils_default.isFunction(parser)) {
          return parser.call(this, value, key);
        }
        if (utils_default.isRegExp(parser)) {
          return parser.exec(value);
        }
        throw new TypeError("parser must be boolean|regexp|function");
      }
    }
  }
  has(header, matcher) {
    header = normalizeHeader(header);
    if (header) {
      const key = utils_default.findKey(this, header);
      return !!(key && this[key] !== void 0 && (!matcher || matchHeaderValue(this, this[key], key, matcher)));
    }
    return false;
  }
  delete(header, matcher) {
    const self2 = this;
    let deleted = false;
    function deleteHeader(_header) {
      _header = normalizeHeader(_header);
      if (_header) {
        const key = utils_default.findKey(self2, _header);
        if (key && (!matcher || matchHeaderValue(self2, self2[key], key, matcher))) {
          delete self2[key];
          deleted = true;
        }
      }
    }
    if (utils_default.isArray(header)) {
      header.forEach(deleteHeader);
    } else {
      deleteHeader(header);
    }
    return deleted;
  }
  clear(matcher) {
    const keys = Object.keys(this);
    let i = keys.length;
    let deleted = false;
    while (i--) {
      const key = keys[i];
      if (!matcher || matchHeaderValue(this, this[key], key, matcher, true)) {
        delete this[key];
        deleted = true;
      }
    }
    return deleted;
  }
  normalize(format) {
    const self2 = this;
    const headers = {};
    utils_default.forEach(this, (value, header) => {
      const key = utils_default.findKey(headers, header);
      if (key) {
        self2[key] = normalizeValue(value);
        delete self2[header];
        return;
      }
      const normalized = format ? formatHeader(header) : String(header).trim();
      if (normalized !== header) {
        delete self2[header];
      }
      self2[normalized] = normalizeValue(value);
      headers[normalized] = true;
    });
    return this;
  }
  concat(...targets) {
    return this.constructor.concat(this, ...targets);
  }
  toJSON(asStrings) {
    const obj = /* @__PURE__ */ Object.create(null);
    utils_default.forEach(this, (value, header) => {
      value != null && value !== false && (obj[header] = asStrings && utils_default.isArray(value) ? value.join(", ") : value);
    });
    return obj;
  }
  [Symbol.iterator]() {
    return Object.entries(this.toJSON())[Symbol.iterator]();
  }
  toString() {
    return Object.entries(this.toJSON()).map(([header, value]) => header + ": " + value).join("\n");
  }
  getSetCookie() {
    const value = this.get("set-cookie");
    return utils_default.isArray(value) ? value : value == null || value === false ? [] : [value];
  }
  get [Symbol.toStringTag]() {
    return "AxiosHeaders";
  }
  static from(thing) {
    return thing instanceof this ? thing : new this(thing);
  }
  static parseParameters(value) {
    return parseParameters(value);
  }
  static concat(first, ...targets) {
    const computed = new this(first);
    targets.forEach((target) => computed.set(target));
    return computed;
  }
  static accessor(header) {
    const internals = this[$internals] = this[$internals] = {
      accessors: {}
    };
    const accessors = internals.accessors;
    const prototype2 = this.prototype;
    function defineAccessor(_header) {
      const lHeader = normalizeHeader(_header);
      if (!accessors[lHeader]) {
        buildAccessors(prototype2, _header);
        accessors[lHeader] = true;
      }
    }
    utils_default.isArray(header) ? header.forEach(defineAccessor) : defineAccessor(header);
    return this;
  }
};
AxiosHeaders.accessor([
  "Content-Type",
  "Content-Length",
  "Accept",
  "Accept-Encoding",
  "User-Agent",
  "Authorization"
]);
utils_default.reduceDescriptors(AxiosHeaders.prototype, ({ value }, key) => {
  let mapped = key[0].toUpperCase() + key.slice(1);
  return {
    get: () => value,
    set(headerValue) {
      this[mapped] = headerValue;
    }
  };
});
utils_default.freezeMethods(AxiosHeaders);
var AxiosHeaders_default = AxiosHeaders;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/AxiosError.js
var REDACTED = "[REDACTED ****]";
function hasOwnOrPrototypeToJSON(source) {
  if (utils_default.hasOwnProp(source, "toJSON")) {
    return true;
  }
  let prototype2 = Object.getPrototypeOf(source);
  while (prototype2 && prototype2 !== Object.prototype) {
    if (utils_default.hasOwnProp(prototype2, "toJSON")) {
      return true;
    }
    prototype2 = Object.getPrototypeOf(prototype2);
  }
  return false;
}
function redactConfig(config, redactKeys) {
  const lowerKeys = new Set(redactKeys.map((k) => String(k).toLowerCase()));
  const seen = [];
  const visit = (source) => {
    if (source === null || typeof source !== "object") return source;
    if (utils_default.isBuffer(source)) return source;
    if (seen.indexOf(source) !== -1) return void 0;
    if (source instanceof AxiosHeaders_default) {
      source = source.toJSON();
    }
    seen.push(source);
    let result;
    if (utils_default.isArray(source)) {
      result = [];
      source.forEach((v, i) => {
        const reducedValue = visit(v);
        if (!utils_default.isUndefined(reducedValue)) {
          result[i] = reducedValue;
        }
      });
    } else {
      if (!utils_default.isPlainObject(source) && hasOwnOrPrototypeToJSON(source)) {
        seen.pop();
        return source;
      }
      result = /* @__PURE__ */ Object.create(null);
      for (const [key, value] of Object.entries(source)) {
        const reducedValue = lowerKeys.has(key.toLowerCase()) ? REDACTED : visit(value);
        if (!utils_default.isUndefined(reducedValue)) {
          result[key] = reducedValue;
        }
      }
    }
    seen.pop();
    return result;
  };
  return visit(config);
}
function stringifySafely(value) {
  try {
    return String(value);
  } catch (err) {
    return "";
  }
}
function aggregateErrorMessage(error) {
  const message = error.errors.map((entry) => {
    try {
      return entry && entry.message ? stringifySafely(entry.message) : stringifySafely(entry);
    } catch (err) {
      return "";
    }
  }).filter(Boolean).join("; ");
  return message || error.name || "AggregateError";
}
var AxiosError = class _AxiosError extends Error {
  static from(error, code, config, request, response, customProps) {
    let message = error.message;
    if (!message && utils_default.isArray(error.errors) && error.errors.length) {
      message = aggregateErrorMessage(error);
    }
    const axiosError = new _AxiosError(message, code || error.code, config, request, response);
    Object.defineProperty(axiosError, "cause", {
      __proto__: null,
      value: error,
      writable: true,
      enumerable: false,
      configurable: true
    });
    axiosError.name = error.name;
    if (error.status != null && axiosError.status == null) {
      axiosError.status = error.status;
    }
    customProps && Object.assign(axiosError, customProps);
    return axiosError;
  }
  /**
   * Create an Error with the specified message, config, error code, request and response.
   *
   * @param {string} message The error message.
   * @param {string} [code] The error code (for example, 'ECONNABORTED').
   * @param {Object} [config] The config.
   * @param {Object} [request] The request.
   * @param {Object} [response] The response.
   *
   * @returns {Error} The created error.
   */
  constructor(message, code, config, request, response) {
    super(message);
    Object.defineProperty(this, "message", {
      // Null-proto descriptor so a polluted Object.prototype.get cannot turn
      // this data descriptor into an accessor descriptor on the way in.
      __proto__: null,
      value: message,
      enumerable: true,
      writable: true,
      configurable: true
    });
    this.name = "AxiosError";
    this.isAxiosError = true;
    code && (this.code = code);
    config && (this.config = config);
    request && (this.request = request);
    if (response) {
      this.response = response;
      this.status = response.status;
    }
  }
  toJSON() {
    const config = this.config;
    const redactKeys = config && utils_default.hasOwnProp(config, "redact") ? config.redact : void 0;
    const serializedConfig = utils_default.isArray(redactKeys) && redactKeys.length > 0 ? redactConfig(config, redactKeys) : utils_default.toJSONObject(config);
    return {
      // Standard
      message: this.message,
      name: this.name,
      // Microsoft
      description: this.description,
      number: this.number,
      // Mozilla
      fileName: this.fileName,
      lineNumber: this.lineNumber,
      columnNumber: this.columnNumber,
      stack: this.stack,
      // Axios
      config: serializedConfig,
      code: this.code,
      status: this.status
    };
  }
};
AxiosError.ERR_BAD_OPTION_VALUE = "ERR_BAD_OPTION_VALUE";
AxiosError.ERR_BAD_OPTION = "ERR_BAD_OPTION";
AxiosError.ECONNABORTED = "ECONNABORTED";
AxiosError.ETIMEDOUT = "ETIMEDOUT";
AxiosError.ECONNREFUSED = "ECONNREFUSED";
AxiosError.ERR_NETWORK = "ERR_NETWORK";
AxiosError.ERR_FR_TOO_MANY_REDIRECTS = "ERR_FR_TOO_MANY_REDIRECTS";
AxiosError.ERR_DEPRECATED = "ERR_DEPRECATED";
AxiosError.ERR_BAD_RESPONSE = "ERR_BAD_RESPONSE";
AxiosError.ERR_BAD_REQUEST = "ERR_BAD_REQUEST";
AxiosError.ERR_CANCELED = "ERR_CANCELED";
AxiosError.ERR_NOT_SUPPORT = "ERR_NOT_SUPPORT";
AxiosError.ERR_INVALID_URL = "ERR_INVALID_URL";
AxiosError.ERR_FORM_DATA_DEPTH_EXCEEDED = "ERR_FORM_DATA_DEPTH_EXCEEDED";
var AxiosError_default = AxiosError;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/node/classes/FormData.js
var import_form_data = __toESM(require_form_data(), 1);
var FormData_default = import_form_data.default;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/node/classes/Buffer.js
var Buffer_default = {
  isBufferAvailable() {
    return typeof Buffer !== "undefined";
  },
  from(value) {
    return Buffer.from(value);
  }
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/toFormData.js
var DEFAULT_FORM_DATA_MAX_DEPTH = 100;
function isVisitable(thing) {
  return utils_default.isPlainObject(thing) || utils_default.isArray(thing);
}
function removeBrackets(key) {
  return utils_default.endsWith(key, "[]") ? key.slice(0, -2) : key;
}
function renderKey(path, key, dots) {
  if (!path) return key;
  return path.concat(key).map(function each(token, i) {
    token = removeBrackets(token);
    return !dots && i ? "[" + token + "]" : token;
  }).join(dots ? "." : "");
}
function isFlatArray(arr) {
  return utils_default.isArray(arr) && !arr.some(isVisitable);
}
var predicates = utils_default.toFlatObject(utils_default, {}, null, function filter(prop) {
  return /^is[A-Z]/.test(prop);
});
function toFormData(obj, formData, options) {
  if (!utils_default.isObject(obj)) {
    throw new TypeError("target must be an object");
  }
  formData = formData || new (FormData_default || FormData)();
  const option = (name, fallback) => {
    const value = utils_default.getSafeProp(options, name);
    return utils_default.isUndefined(value) ? fallback : value;
  };
  const metaTokens = option("metaTokens", true);
  const visitor = option("visitor") || defaultVisitor;
  const dots = option("dots", false);
  const indexes = option("indexes", false);
  const _Blob = option("Blob") || typeof Blob !== "undefined" && Blob;
  const maxDepth = option("maxDepth", DEFAULT_FORM_DATA_MAX_DEPTH);
  const useBlob = _Blob && utils_default.isSpecCompliantForm(formData);
  const stack = [];
  if (!utils_default.isFunction(visitor)) {
    throw new TypeError("visitor must be a function");
  }
  function convertValue(value) {
    if (value === null) return "";
    if (utils_default.isDate(value)) {
      return value.toISOString();
    }
    if (utils_default.isBoolean(value)) {
      return value.toString();
    }
    if (!useBlob && utils_default.isBlob(value)) {
      throw new AxiosError_default("Blob is not supported. Use a Buffer instead.");
    }
    if (utils_default.isArrayBuffer(value) || utils_default.isTypedArray(value)) {
      if (useBlob && typeof _Blob === "function") {
        return new _Blob([value]);
      }
      if (Buffer_default && Buffer_default.isBufferAvailable()) {
        return Buffer_default.from(value);
      }
      throw new AxiosError_default(
        "Blob is not supported. Use a Buffer instead.",
        AxiosError_default.ERR_NOT_SUPPORT
      );
    }
    return value;
  }
  function throwIfMaxDepthExceeded(depth) {
    if (depth > maxDepth) {
      throw new AxiosError_default(
        "Object is too deeply nested (" + depth + " levels). Max depth: " + maxDepth,
        AxiosError_default.ERR_FORM_DATA_DEPTH_EXCEEDED
      );
    }
  }
  function stringifyWithDepthLimit(value, depth) {
    if (maxDepth === Infinity) {
      return JSON.stringify(value);
    }
    const ancestors = [];
    return JSON.stringify(value, function limitDepth(_key, currentValue) {
      if (!utils_default.isObject(currentValue)) {
        return currentValue;
      }
      while (ancestors.length && ancestors[ancestors.length - 1] !== this) {
        ancestors.pop();
      }
      ancestors.push(currentValue);
      throwIfMaxDepthExceeded(depth + ancestors.length - 1);
      return currentValue;
    });
  }
  function defaultVisitor(value, key, path) {
    let arr = value;
    if (utils_default.isReactNative(formData) && utils_default.isReactNativeBlob(value)) {
      formData.append(renderKey(path, key, dots), convertValue(value));
      return false;
    }
    if (value && !path && typeof value === "object") {
      if (utils_default.endsWith(key, "{}")) {
        key = metaTokens ? key : key.slice(0, -2);
        value = stringifyWithDepthLimit(value, 1);
      } else if (utils_default.isArray(value) && isFlatArray(value) || (utils_default.isFileList(value) || utils_default.endsWith(key, "[]")) && (arr = utils_default.toArray(value))) {
        key = removeBrackets(key);
        arr.forEach(function each(el, index2) {
          !(utils_default.isUndefined(el) || el === null) && formData.append(
            // eslint-disable-next-line no-nested-ternary
            indexes === true ? renderKey([key], index2, dots) : indexes === null ? key : key + "[]",
            convertValue(el)
          );
        });
        return false;
      }
    }
    if (isVisitable(value)) {
      return true;
    }
    formData.append(renderKey(path, key, dots), convertValue(value));
    return false;
  }
  const exposedHelpers = Object.assign(predicates, {
    defaultVisitor,
    convertValue,
    isVisitable
  });
  function build(value, path, depth = 0) {
    if (utils_default.isUndefined(value)) return;
    throwIfMaxDepthExceeded(depth);
    if (stack.indexOf(value) !== -1) {
      throw new Error("Circular reference detected in " + path.join("."));
    }
    stack.push(value);
    utils_default.forEach(value, function each(el, key) {
      const result = !(utils_default.isUndefined(el) || el === null) && visitor.call(formData, el, utils_default.isString(key) ? key.trim() : key, path, exposedHelpers);
      if (result === true) {
        build(el, path ? path.concat(key) : [key], depth + 1);
      }
    });
    stack.pop();
  }
  if (!utils_default.isObject(obj)) {
    throw new TypeError("data must be an object");
  }
  build(obj);
  return formData;
}
var toFormData_default = toFormData;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/AxiosURLSearchParams.js
function encode(str) {
  const charMap = {
    "!": "%21",
    "'": "%27",
    "(": "%28",
    ")": "%29",
    "~": "%7E",
    "%20": "+"
  };
  return encodeURIComponent(str).replace(/[!'()~]|%20/g, function replacer(match) {
    return charMap[match];
  });
}
function AxiosURLSearchParams(params, options) {
  this._pairs = [];
  params && toFormData_default(params, this, options);
}
var prototype = AxiosURLSearchParams.prototype;
prototype.append = function append(name, value) {
  this._pairs.push([name, value]);
};
prototype.toString = function toString2(encoder) {
  const _encode = encoder ? (value) => encoder.call(this, value, encode) : encode;
  return this._pairs.map(function each(pair) {
    return _encode(pair[0]) + "=" + _encode(pair[1]);
  }, "").join("&");
};
var AxiosURLSearchParams_default = AxiosURLSearchParams;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/buildURL.js
function encode2(val) {
  return encodeURIComponent(val).replace(/%3A/gi, ":").replace(/%24/g, "$").replace(/%2C/gi, ",").replace(/%20/g, "+");
}
function buildURL(url2, params, options) {
  if (!params) {
    return url2;
  }
  url2 = url2 || "";
  const _options = utils_default.isFunction(options) ? {
    serialize: options
  } : options;
  const _encode = utils_default.getSafeProp(_options, "encode") || encode2;
  const serializeFn = utils_default.getSafeProp(_options, "serialize");
  let serializedParams;
  if (serializeFn) {
    serializedParams = serializeFn(params, _options);
  } else {
    serializedParams = utils_default.isURLSearchParams(params) ? params.toString() : new AxiosURLSearchParams_default(params, _options).toString(_encode);
  }
  if (serializedParams) {
    const hashmarkIndex = url2.indexOf("#");
    if (hashmarkIndex !== -1) {
      url2 = url2.slice(0, hashmarkIndex);
    }
    url2 += (url2.indexOf("?") === -1 ? "?" : "&") + serializedParams;
  }
  return url2;
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/InterceptorManager.js
var $internals2 = Symbol("internals");
function countHandlers(handlers) {
  return handlers ? handlers.length : 0;
}
function trimHandlers(handlers) {
  if (!handlers) {
    return;
  }
  while (handlers.length && handlers[handlers.length - 1] === null) {
    handlers.pop();
  }
}
function syncHandlerEntries(manager, internals) {
  const handlers = manager.handlers;
  const length = countHandlers(handlers);
  if (handlers !== internals.handlersRef) {
    internals.handlersRef = handlers;
    internals.handlerEntries.clear();
  } else if (length !== internals.handlersLength) {
    if (!length) {
      internals.handlerEntries.clear();
    } else {
      internals.handlerEntries.forEach(function removeStaleEntry(entry, id) {
        if (handlers[entry.index] !== entry.handler) {
          internals.handlerEntries.delete(id);
        }
      });
    }
  }
  internals.handlersLength = length;
}
var InterceptorManager = class {
  constructor() {
    this.handlers = [];
    this[$internals2] = {
      handlersRef: this.handlers,
      handlersLength: this.handlers.length,
      handlerEntries: /* @__PURE__ */ new Map(),
      iterationDepth: 0,
      nextId: 0
    };
  }
  /**
   * Add a new interceptor to the stack
   *
   * @param {Function} fulfilled The function to handle `then` for a `Promise`
   * @param {Function} rejected The function to handle `reject` for a `Promise`
   * @param {Object} options The options for the interceptor, synchronous and runWhen
   *
   * @return {Number} An ID used to remove interceptor later
   */
  use(fulfilled, rejected, options) {
    const handler2 = {
      fulfilled,
      rejected,
      synchronous: options ? options.synchronous : false,
      runWhen: options ? options.runWhen : null
    };
    const internals = this[$internals2];
    if (this.handlers == null) {
      this.handlers = [];
    }
    syncHandlerEntries(this, internals);
    const id = internals.nextId++;
    this.handlers.push(handler2);
    internals.handlerEntries.set(id, {
      handler: handler2,
      index: this.handlers.length - 1
    });
    internals.handlersLength = this.handlers.length;
    return id;
  }
  /**
   * Remove an interceptor from the stack
   *
   * @param {Number} id The ID that was returned by `use`
   *
   * @returns {void}
   */
  eject(id) {
    const internals = this[$internals2];
    syncHandlerEntries(this, internals);
    const entry = internals.handlerEntries.get(id);
    if (entry) {
      internals.handlerEntries.delete(id);
      if (this.handlers[entry.index] !== entry.handler) {
        return;
      }
      this.handlers[entry.index] = null;
      if (!internals.iterationDepth) {
        trimHandlers(this.handlers);
        internals.handlersLength = this.handlers.length;
      }
    }
  }
  /**
   * Clear all interceptors from the stack
   *
   * @returns {void}
   */
  clear() {
    if (this.handlers) {
      this.handlers = [];
      syncHandlerEntries(this, this[$internals2]);
    }
  }
  /**
   * Iterate over all the registered interceptors
   *
   * This method is particularly useful for skipping over any
   * interceptors that may have become `null` calling `eject`.
   *
   * @param {Function} fn The function to call for each interceptor
   *
   * @returns {void}
   */
  forEach(fn) {
    const internals = this[$internals2];
    syncHandlerEntries(this, internals);
    internals.iterationDepth++;
    try {
      utils_default.forEach(this.handlers, function forEachHandler(h) {
        if (h !== null) {
          fn(h);
        }
      });
    } finally {
      if (!--internals.iterationDepth) {
        syncHandlerEntries(this, internals);
        trimHandlers(this.handlers);
        internals.handlersLength = countHandlers(this.handlers);
      }
    }
  }
};
var InterceptorManager_default = InterceptorManager;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/defaults/transitional.js
var transitional_default = {
  silentJSONParsing: true,
  forcedJSONParsing: true,
  clarifyTimeoutError: false,
  legacyInterceptorReqResOrdering: true,
  advertiseZstdAcceptEncoding: false,
  validateStatusUndefinedResolves: true
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/node/index.js
import crypto2 from "crypto";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/node/classes/URLSearchParams.js
import url from "url";
var URLSearchParams_default = url.URLSearchParams;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/node/index.js
var ALPHA = "abcdefghijklmnopqrstuvwxyz";
var DIGIT = "0123456789";
var ALPHABET = {
  DIGIT,
  ALPHA,
  ALPHA_DIGIT: ALPHA + ALPHA.toUpperCase() + DIGIT
};
var generateString = (size = 16, alphabet = ALPHABET.ALPHA_DIGIT) => {
  let str = "";
  const { length } = alphabet;
  const randomValues = new Uint32Array(size);
  crypto2.randomFillSync(randomValues);
  for (let i = 0; i < size; i++) {
    str += alphabet[randomValues[i] % length];
  }
  return str;
};
var node_default = {
  isNode: true,
  classes: {
    URLSearchParams: URLSearchParams_default,
    FormData: FormData_default,
    Blob: typeof Blob !== "undefined" && Blob || null
  },
  ALPHABET,
  generateString,
  protocols: ["http", "https", "file", "data"]
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/common/utils.js
var utils_exports = {};
__export(utils_exports, {
  hasBrowserEnv: () => hasBrowserEnv,
  hasStandardBrowserEnv: () => hasStandardBrowserEnv,
  hasStandardBrowserWebWorkerEnv: () => hasStandardBrowserWebWorkerEnv,
  navigator: () => _navigator,
  origin: () => origin
});
var hasBrowserEnv = typeof window !== "undefined" && typeof document !== "undefined";
var _navigator = typeof navigator === "object" && navigator || void 0;
var hasStandardBrowserEnv = hasBrowserEnv && (!_navigator || ["ReactNative", "NativeScript", "NS"].indexOf(_navigator.product) < 0);
var hasStandardBrowserWebWorkerEnv = (() => {
  return typeof WorkerGlobalScope !== "undefined" && // eslint-disable-next-line no-undef
  self instanceof WorkerGlobalScope && typeof self.importScripts === "function";
})();
var origin = hasBrowserEnv && window.location.href || "http://localhost";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/platform/index.js
var platform_default = {
  ...utils_exports,
  ...node_default
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/toURLEncodedForm.js
function toURLEncodedForm(data, options) {
  return toFormData_default(data, new platform_default.classes.URLSearchParams(), {
    visitor: function(value, key, path, helpers) {
      if (platform_default.isNode && utils_default.isBuffer(value)) {
        this.append(key, value.toString("base64"));
        return false;
      }
      return helpers.defaultVisitor.apply(this, arguments);
    },
    ...options
  });
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/formDataToJSON.js
var MAX_DEPTH = DEFAULT_FORM_DATA_MAX_DEPTH;
function throwIfDepthExceeded(index2) {
  if (index2 > MAX_DEPTH) {
    throw new AxiosError_default(
      "FormData field is too deeply nested (" + index2 + " levels). Max depth: " + MAX_DEPTH,
      AxiosError_default.ERR_FORM_DATA_DEPTH_EXCEEDED
    );
  }
}
function parsePropPath(name) {
  const path = [];
  const pattern = /[^.[\]]+|\[([^.[\]]*)]/g;
  let match;
  while ((match = pattern.exec(name)) !== null) {
    throwIfDepthExceeded(path.length);
    path.push(match[0] === "[]" ? "" : match[1] || match[0]);
  }
  return path;
}
function arrayToObject(arr) {
  const obj = {};
  const keys = Object.keys(arr);
  let i;
  const len = keys.length;
  let key;
  for (i = 0; i < len; i++) {
    key = keys[i];
    obj[key] = arr[key];
  }
  return obj;
}
function formDataToJSON(formData) {
  function buildPath(path, value, target, index2) {
    throwIfDepthExceeded(index2);
    let name = path[index2++];
    if (name === "__proto__") return true;
    const isNumericKey = Number.isFinite(+name);
    const isLast = index2 >= path.length;
    name = !name && utils_default.isArray(target) ? target.length : name;
    if (isLast) {
      if (utils_default.hasOwnProp(target, name)) {
        target[name] = utils_default.isArray(target[name]) ? target[name].concat(value) : [target[name], value];
      } else {
        target[name] = value;
      }
      return !isNumericKey;
    }
    if (!utils_default.hasOwnProp(target, name) || !utils_default.isObject(target[name])) {
      target[name] = [];
    }
    const result = buildPath(path, value, target[name], index2);
    if (result && utils_default.isArray(target[name])) {
      target[name] = arrayToObject(target[name]);
    }
    return !isNumericKey;
  }
  if (utils_default.isFormData(formData) && utils_default.isFunction(formData.entries)) {
    const obj = {};
    utils_default.forEachEntry(formData, (name, value) => {
      buildPath(parsePropPath(name), value, obj, 0);
    });
    return obj;
  }
  return null;
}
var formDataToJSON_default = formDataToJSON;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/methodList.js
var methodList = Object.freeze([
  "get",
  "delete",
  "head",
  "options",
  "post",
  "put",
  "patch",
  "purge",
  "link",
  "unlink",
  "query"
]);
var methodList_default = methodList;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/defaults/index.js
var own = (obj, key) => obj != null && utils_default.hasOwnProp(obj, key) ? obj[key] : void 0;
function stringifySafely2(rawValue, parser, encoder) {
  if (utils_default.isString(rawValue)) {
    try {
      (parser || JSON.parse)(rawValue);
      return utils_default.trim(rawValue);
    } catch (e) {
      if (e.name !== "SyntaxError") {
        throw e;
      }
    }
  }
  return (encoder || JSON.stringify)(rawValue);
}
var defaults = {
  transitional: transitional_default,
  adapter: ["xhr", "http", "fetch"],
  transformRequest: [
    function transformRequest(data, headers) {
      const contentType = headers.getContentType() || "";
      const hasJSONContentType = contentType.indexOf("application/json") > -1;
      const isObjectPayload = utils_default.isObject(data);
      if (isObjectPayload && utils_default.isHTMLForm(data)) {
        data = new FormData(data);
      }
      const isFormData2 = utils_default.isFormData(data);
      if (isFormData2) {
        return hasJSONContentType ? JSON.stringify(formDataToJSON_default(data)) : data;
      }
      if (utils_default.isArrayBuffer(data) || utils_default.isBuffer(data) || utils_default.isStream(data) || utils_default.isFile(data) || utils_default.isBlob(data) || utils_default.isReadableStream(data)) {
        return data;
      }
      if (utils_default.isArrayBufferView(data)) {
        return data.buffer;
      }
      if (utils_default.isURLSearchParams(data)) {
        headers.setContentType("application/x-www-form-urlencoded;charset=utf-8", false);
        return data.toString();
      }
      let isFileList2;
      if (isObjectPayload) {
        const formSerializer = own(this, "formSerializer");
        if (contentType.indexOf("application/x-www-form-urlencoded") > -1) {
          return toURLEncodedForm(data, formSerializer).toString();
        }
        if ((isFileList2 = utils_default.isFileList(data)) || contentType.indexOf("multipart/form-data") > -1) {
          const env = own(this, "env");
          const _FormData = env && env.FormData;
          return toFormData_default(
            isFileList2 ? { "files[]": data } : data,
            _FormData && new _FormData(),
            formSerializer
          );
        }
      }
      if (isObjectPayload || hasJSONContentType) {
        headers.setContentType("application/json", false);
        return stringifySafely2(data);
      }
      return data;
    }
  ],
  transformResponse: [
    function transformResponse(data) {
      const transitional2 = own(this, "transitional") || defaults.transitional;
      const forcedJSONParsing = transitional2 && transitional2.forcedJSONParsing;
      const responseType = own(this, "responseType");
      const JSONRequested = responseType === "json";
      if (utils_default.isResponse(data) || utils_default.isReadableStream(data)) {
        return data;
      }
      if (data && utils_default.isString(data) && (forcedJSONParsing && !responseType || JSONRequested)) {
        const silentJSONParsing = transitional2 && transitional2.silentJSONParsing;
        const strictJSONParsing = !silentJSONParsing && JSONRequested;
        try {
          return JSON.parse(data, own(this, "parseReviver"));
        } catch (e) {
          if (strictJSONParsing) {
            if (e.name === "SyntaxError") {
              throw AxiosError_default.from(e, AxiosError_default.ERR_BAD_RESPONSE, this, null, own(this, "response"));
            }
            throw e;
          }
        }
      }
      return data;
    }
  ],
  /**
   * A timeout in milliseconds to abort a request. If set to 0 (default) a
   * timeout is not created.
   */
  timeout: 0,
  xsrfCookieName: "XSRF-TOKEN",
  xsrfHeaderName: "X-XSRF-TOKEN",
  maxContentLength: -1,
  maxBodyLength: -1,
  env: {
    FormData: platform_default.classes.FormData,
    Blob: platform_default.classes.Blob
  },
  validateStatus: function validateStatus(status2) {
    return status2 >= 200 && status2 < 300;
  },
  headers: {
    common: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": void 0
    }
  }
};
utils_default.forEach(methodList_default, (method) => {
  defaults.headers[method] = {};
});
var defaults_default = defaults;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/transformData.js
function transformData(fns, response) {
  const config = this || defaults_default;
  const context = response || config;
  const headers = AxiosHeaders_default.from(context.headers);
  let data = context.data;
  utils_default.forEach(fns, function transform(fn) {
    data = fn.call(config, data, headers.normalize(), response ? response.status : void 0);
  });
  headers.normalize();
  return data;
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/cancel/isCancel.js
function isCancel(value) {
  return !!(value && value.__CANCEL__);
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/cancel/CanceledError.js
var CanceledError = class extends AxiosError_default {
  /**
   * A `CanceledError` is an object that is thrown when an operation is canceled.
   *
   * @param {string=} message The message.
   * @param {Object=} config The config.
   * @param {Object=} request The request.
   *
   * @returns {CanceledError} The created error.
   */
  constructor(message, config, request) {
    super(message == null ? "canceled" : message, AxiosError_default.ERR_CANCELED, config, request);
    this.name = "CanceledError";
    this.__CANCEL__ = true;
  }
};
var CanceledError_default = CanceledError;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/settle.js
function settle(resolve, reject, response) {
  const validateStatus2 = response.config.validateStatus;
  if (!response.status || !validateStatus2 || validateStatus2(response.status)) {
    resolve(response);
  } else {
    reject(new AxiosError_default(
      "Request failed with status code " + response.status,
      response.status >= 400 && response.status < 500 ? AxiosError_default.ERR_BAD_REQUEST : AxiosError_default.ERR_BAD_RESPONSE,
      response.config,
      response.request,
      response
    ));
  }
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/isAbsoluteURL.js
function isAbsoluteURL(url2) {
  if (typeof url2 !== "string") {
    return false;
  }
  return /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url2);
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/combineURLs.js
function combineURLs(baseURL, relativeURL) {
  if (!relativeURL) {
    return baseURL;
  }
  let end = baseURL.length;
  while (end > 0 && baseURL.charCodeAt(end - 1) === 47) {
    end--;
  }
  return baseURL.slice(0, end) + "/" + relativeURL.replace(/^\/+/, "");
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/normalizeURLForProtocolCheck.js
var urlParserControlCharacters = /[\t\n\r]/g;
function normalizeURLForProtocolCheck(url2) {
  if (typeof url2 !== "string") {
    return url2;
  }
  let start = 0;
  while (start < url2.length && url2.charCodeAt(start) <= 32) {
    start++;
  }
  return url2.slice(start).replace(urlParserControlCharacters, "");
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/buildFullPath.js
var malformedHttpProtocol = /^https?:(?!\/\/)/i;
function redactFragment(fragment) {
  if (!fragment) {
    return fragment;
  }
  return fragment.replace(/(^|&)([^=&]*=)?[^&]+/g, (match, separator, parameterName = "") => {
    return `${separator}${parameterName}${REDACTED}`;
  });
}
function redactSensitiveURLParts(url2) {
  const redactedURL = url2.replace(/^(https?:\/{0,2})[^/?#]*@/i, `$1${REDACTED}@`);
  const fragmentIndex = redactedURL.indexOf("#");
  const urlWithoutFragment = fragmentIndex === -1 ? redactedURL : redactedURL.slice(0, fragmentIndex);
  const redactedURLWithoutFragment = urlWithoutFragment.replace(
    /([?&][^=&#]*=)[^&#]*/g,
    `$1${REDACTED}`
  );
  if (fragmentIndex === -1) {
    return redactedURLWithoutFragment;
  }
  return `${redactedURLWithoutFragment}#${redactFragment(redactedURL.slice(fragmentIndex + 1))}`;
}
function assertValidHttpProtocolURL(url2, config) {
  if (typeof url2 === "string") {
    const normalizedURL = normalizeURLForProtocolCheck(url2);
    if (malformedHttpProtocol.test(normalizedURL)) {
      throw new AxiosError_default(
        `Invalid URL ${JSON.stringify(redactSensitiveURLParts(normalizedURL))}: missing "//" after protocol`,
        AxiosError_default.ERR_INVALID_URL,
        config
      );
    }
  }
}
function buildFullPath(baseURL, requestedURL, allowAbsoluteUrls, config) {
  assertValidHttpProtocolURL(requestedURL, config);
  let isRelativeUrl = !isAbsoluteURL(requestedURL);
  if (baseURL && (isRelativeUrl || allowAbsoluteUrls === false)) {
    assertValidHttpProtocolURL(baseURL, config);
    return combineURLs(baseURL, requestedURL);
  }
  return requestedURL;
}

// ../../../node_modules/.pnpm/proxy-from-env@2.1.0/node_modules/proxy-from-env/index.js
var DEFAULT_PORTS = {
  ftp: 21,
  gopher: 70,
  http: 80,
  https: 443,
  ws: 80,
  wss: 443
};
function parseUrl(urlString) {
  try {
    return new URL(urlString);
  } catch {
    return null;
  }
}
function getProxyForUrl(url2) {
  var parsedUrl = (typeof url2 === "string" ? parseUrl(url2) : url2) || {};
  var proto = parsedUrl.protocol;
  var hostname = parsedUrl.host;
  var port = parsedUrl.port;
  if (typeof hostname !== "string" || !hostname || typeof proto !== "string") {
    return "";
  }
  proto = proto.split(":", 1)[0];
  hostname = hostname.replace(/:\d*$/, "");
  port = parseInt(port) || DEFAULT_PORTS[proto] || 0;
  if (!shouldProxy(hostname, port)) {
    return "";
  }
  var proxy = getEnv(proto + "_proxy") || getEnv("all_proxy");
  if (proxy && proxy.indexOf("://") === -1) {
    proxy = proto + "://" + proxy;
  }
  return proxy;
}
function shouldProxy(hostname, port) {
  var NO_PROXY = getEnv("no_proxy").toLowerCase();
  if (!NO_PROXY) {
    return true;
  }
  if (NO_PROXY === "*") {
    return false;
  }
  return NO_PROXY.split(/[,\s]/).every(function(proxy) {
    if (!proxy) {
      return true;
    }
    var parsedProxy = proxy.match(/^(.+):(\d+)$/);
    var parsedProxyHostname = parsedProxy ? parsedProxy[1] : proxy;
    var parsedProxyPort = parsedProxy ? parseInt(parsedProxy[2]) : 0;
    if (parsedProxyPort && parsedProxyPort !== port) {
      return true;
    }
    if (!/^[.*]/.test(parsedProxyHostname)) {
      return hostname !== parsedProxyHostname;
    }
    if (parsedProxyHostname.charAt(0) === "*") {
      parsedProxyHostname = parsedProxyHostname.slice(1);
    }
    return !hostname.endsWith(parsedProxyHostname);
  });
}
function getEnv(key) {
  return process.env[key.toLowerCase()] || process.env[key.toUpperCase()] || "";
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/http.js
var import_https_proxy_agent = __toESM(require_dist(), 1);
var import_follow_redirects = __toESM(require_follow_redirects(), 1);
import http from "http";
import https from "https";
import http22 from "http2";
import util3 from "util";
import { resolve as resolvePath } from "path";
import zlib from "zlib";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/env/data.js
var VERSION = "1.20.0";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/parseProtocol.js
function parseProtocol(url2) {
  const match = /^([-+\w]{1,25}):(?:\/\/)?/.exec(url2);
  return match && match[1] || "";
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/fromDataURI.js
var DATA_URL_PATTERN = /^([^,;/]+\/[^,;/]+)?((?:;[^,;=]+=[^,;]+)*)(;base64)?,([\s\S]*)$/;
function fromDataURI(uri, asBlob, options) {
  const _Blob = options && options.Blob || platform_default.classes.Blob;
  const protocol = parseProtocol(uri);
  if (asBlob === void 0 && _Blob) {
    asBlob = true;
  }
  if (protocol === "data") {
    uri = protocol.length ? uri.slice(protocol.length + 1) : uri;
    const match = DATA_URL_PATTERN.exec(uri);
    if (!match) {
      throw new AxiosError_default("Invalid URL", AxiosError_default.ERR_INVALID_URL);
    }
    const type = match[1];
    const params = match[2];
    const encoding = match[3] ? "base64" : "utf8";
    const body = match[4];
    let mime = "";
    if (type) {
      mime = params ? type + params : type;
    } else if (params) {
      mime = "text/plain" + params;
    }
    const buffer = encoding === "base64" ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), encoding);
    if (asBlob) {
      if (!_Blob) {
        throw new AxiosError_default("Blob is not supported", AxiosError_default.ERR_NOT_SUPPORT);
      }
      return new _Blob([buffer], { type: mime });
    }
    return buffer;
  }
  throw new AxiosError_default("Unsupported protocol " + protocol, AxiosError_default.ERR_NOT_SUPPORT);
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/http.js
import stream3 from "stream";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/setFormDataHeaders.js
var FORM_DATA_CONTENT_HEADERS = ["content-type", "content-length"];
function setFormDataHeaders(headers, formHeaders, policy) {
  if (policy !== "content-only") {
    headers.set(formHeaders);
    return;
  }
  Object.entries(formHeaders || {}).forEach(([key, val]) => {
    if (FORM_DATA_CONTENT_HEADERS.includes(key.toLowerCase())) {
      headers.set(key, val);
    }
  });
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/AxiosTransformStream.js
import stream from "stream";
var kInternals = Symbol("internals");
var AxiosTransformStream = class extends stream.Transform {
  constructor(options) {
    options = utils_default.toFlatObject(
      options,
      {
        maxRate: 0,
        chunkSize: 64 * 1024,
        minChunkSize: 100,
        timeWindow: 500,
        ticksRate: 2,
        samplesCount: 15
      },
      null,
      (prop, source) => {
        return !utils_default.isUndefined(source[prop]);
      }
    );
    super({
      readableHighWaterMark: options.chunkSize
    });
    const internals = this[kInternals] = {
      timeWindow: options.timeWindow,
      chunkSize: options.chunkSize,
      maxRate: options.maxRate,
      minChunkSize: options.minChunkSize,
      bytesSeen: 0,
      isCaptured: false,
      notifiedBytesLoaded: 0,
      ts: Date.now(),
      bytes: 0,
      onReadCallback: null
    };
    this.on("newListener", (event) => {
      if (event === "progress") {
        if (!internals.isCaptured) {
          internals.isCaptured = true;
        }
      }
    });
  }
  _read(size) {
    const internals = this[kInternals];
    if (internals.onReadCallback) {
      internals.onReadCallback();
    }
    return super._read(size);
  }
  _transform(chunk, encoding, callback) {
    const internals = this[kInternals];
    const maxRate = internals.maxRate;
    const readableHighWaterMark = this.readableHighWaterMark;
    const timeWindow = internals.timeWindow;
    const divider = 1e3 / timeWindow;
    const bytesThreshold = maxRate / divider;
    const minChunkSize = internals.minChunkSize !== false ? Math.max(internals.minChunkSize, bytesThreshold * 0.01) : 0;
    const pushChunk = (_chunk, _callback) => {
      const bytes = Buffer.byteLength(_chunk);
      internals.bytesSeen += bytes;
      internals.bytes += bytes;
      internals.isCaptured && this.emit("progress", internals.bytesSeen);
      if (this.push(_chunk)) {
        process.nextTick(_callback);
      } else {
        internals.onReadCallback = () => {
          internals.onReadCallback = null;
          process.nextTick(_callback);
        };
      }
    };
    const transformChunk = (_chunk, _callback) => {
      const chunkSize = Buffer.byteLength(_chunk);
      let chunkRemainder = null;
      let maxChunkSize = readableHighWaterMark;
      let bytesLeft;
      let passed2 = 0;
      if (maxRate) {
        const now = Date.now();
        if (!internals.ts || (passed2 = now - internals.ts) >= timeWindow) {
          internals.ts = now;
          bytesLeft = bytesThreshold - internals.bytes;
          internals.bytes = bytesLeft < 0 ? -bytesLeft : 0;
          passed2 = 0;
        }
        bytesLeft = bytesThreshold - internals.bytes;
      }
      if (maxRate) {
        if (bytesLeft <= 0) {
          return setTimeout(() => {
            _callback(null, _chunk);
          }, timeWindow - passed2);
        }
        if (bytesLeft < maxChunkSize) {
          maxChunkSize = bytesLeft;
        }
      }
      if (maxChunkSize && chunkSize > maxChunkSize && chunkSize - maxChunkSize > minChunkSize) {
        chunkRemainder = _chunk.subarray(maxChunkSize);
        _chunk = _chunk.subarray(0, maxChunkSize);
      }
      pushChunk(
        _chunk,
        chunkRemainder ? () => {
          process.nextTick(_callback, null, chunkRemainder);
        } : _callback
      );
    };
    transformChunk(chunk, function transformNextChunk(err, _chunk) {
      if (err) {
        return callback(err);
      }
      if (_chunk) {
        transformChunk(_chunk, transformNextChunk);
      } else {
        callback(null);
      }
    });
  }
};
var AxiosTransformStream_default = AxiosTransformStream;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/http.js
import { EventEmitter } from "events";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/formDataToStream.js
import util from "util";
import { Readable } from "stream";

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/readBlob.js
var { asyncIterator } = Symbol;
var readBlob = async function* (blob) {
  if (blob.stream) {
    yield* blob.stream();
  } else if (blob.arrayBuffer) {
    yield await blob.arrayBuffer();
  } else if (blob[asyncIterator]) {
    yield* blob[asyncIterator]();
  } else {
    yield blob;
  }
};
var readBlob_default = readBlob;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/formDataToStream.js
var BOUNDARY_ALPHABET = platform_default.ALPHABET.ALPHA_DIGIT + "-_";
var textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : new util.TextEncoder();
var CRLF = "\r\n";
var CRLF_BYTES = textEncoder.encode(CRLF);
var CRLF_BYTES_COUNT = 2;
var FormDataPart = class {
  constructor(name, value) {
    const { escapeName } = this.constructor;
    const isStringValue = utils_default.isString(value);
    let headers = `Content-Disposition: form-data; name="${escapeName(name)}"${!isStringValue && value.name ? `; filename="${escapeName(value.name)}"` : ""}${CRLF}`;
    if (isStringValue) {
      value = textEncoder.encode(String(value).replace(/\r?\n|\r\n?/g, CRLF));
    } else {
      const safeType = String(value.type || "application/octet-stream").replace(/[\r\n]/g, "");
      headers += `Content-Type: ${safeType}${CRLF}`;
    }
    this.headers = textEncoder.encode(headers + CRLF);
    this.contentLength = isStringValue ? value.byteLength : value.size;
    this.size = this.headers.byteLength + this.contentLength + CRLF_BYTES_COUNT;
    this.name = name;
    this.value = value;
  }
  async *encode() {
    yield this.headers;
    const { value } = this;
    if (utils_default.isTypedArray(value)) {
      yield value;
    } else {
      yield* readBlob_default(value);
    }
    yield CRLF_BYTES;
  }
  static escapeName(name) {
    return String(name).replace(
      /[\r\n"]/g,
      (match) => ({
        "\r": "%0D",
        "\n": "%0A",
        '"': "%22"
      })[match]
    );
  }
};
var formDataToStream = (form, headersHandler, options) => {
  const {
    tag = "form-data-boundary",
    size = 25,
    boundary = tag + "-" + platform_default.generateString(size, BOUNDARY_ALPHABET)
  } = options || {};
  if (!utils_default.isFormData(form)) {
    throw new TypeError("FormData instance required");
  }
  if (boundary.length < 1 || boundary.length > 70) {
    throw new Error("boundary must be 1-70 characters long");
  }
  const boundaryBytes = textEncoder.encode("--" + boundary + CRLF);
  const footerBytes = textEncoder.encode("--" + boundary + "--" + CRLF);
  let contentLength = footerBytes.byteLength;
  const parts = Array.from(form.entries()).map(([name, value]) => {
    const part = new FormDataPart(name, value);
    contentLength += part.size;
    return part;
  });
  contentLength += boundaryBytes.byteLength * parts.length;
  contentLength = utils_default.toFiniteNumber(contentLength);
  const computedHeaders = {
    "Content-Type": `multipart/form-data; boundary=${boundary}`
  };
  if (Number.isFinite(contentLength)) {
    computedHeaders["Content-Length"] = contentLength;
  }
  headersHandler && headersHandler(computedHeaders);
  return Readable.from(
    async function* () {
      for (const part of parts) {
        yield boundaryBytes;
        yield* part.encode();
      }
      yield footerBytes;
    }()
  );
};
var formDataToStream_default = formDataToStream;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/ZlibHeaderTransformStream.js
import stream2 from "stream";
var ZlibHeaderTransformStream = class extends stream2.Transform {
  __transform(chunk, encoding, callback) {
    this.push(chunk);
    callback();
  }
  _transform(chunk, encoding, callback) {
    if (chunk.length !== 0) {
      this._transform = this.__transform;
      if (chunk[0] !== 120) {
        const header = Buffer.alloc(2);
        header[0] = 120;
        header[1] = 156;
        this.push(header, encoding);
      }
    }
    this.__transform(chunk, encoding, callback);
  }
};
var ZlibHeaderTransformStream_default = ZlibHeaderTransformStream;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/Http2Sessions.js
import http2 from "http2";
import util2 from "util";
var Http2Sessions = class {
  constructor() {
    this.sessions = /* @__PURE__ */ Object.create(null);
  }
  getSession(authority, options) {
    options = Object.assign(
      /* @__PURE__ */ Object.create(null),
      {
        sessionTimeout: 1e3
      },
      options
    );
    let authoritySessions = this.sessions[authority];
    if (authoritySessions) {
      let len = authoritySessions.length;
      for (let i = 0; i < len; i++) {
        const [sessionHandle, sessionOptions] = authoritySessions[i];
        if (!sessionHandle.destroyed && !sessionHandle.closed && util2.isDeepStrictEqual(sessionOptions, options)) {
          return sessionHandle;
        }
      }
    }
    const session2 = http2.connect(authority, options);
    let removed;
    let timer;
    const removeSession = () => {
      if (removed) {
        return;
      }
      removed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      let entries = authoritySessions, len = entries.length, i = len;
      while (i--) {
        if (entries[i][0] === session2) {
          if (len === 1) {
            delete this.sessions[authority];
          } else {
            entries.splice(i, 1);
          }
          if (!session2.closed) {
            session2.close();
          }
          return;
        }
      }
    };
    const originalRequestFn = session2.request;
    const { sessionTimeout } = options;
    if (sessionTimeout != null) {
      let streamsCount = 0;
      session2.request = function() {
        const stream4 = originalRequestFn.apply(this, arguments);
        streamsCount++;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        stream4.once("close", () => {
          if (!--streamsCount) {
            timer = setTimeout(() => {
              timer = null;
              removeSession();
            }, sessionTimeout);
          }
        });
        return stream4;
      };
    }
    session2.once("close", removeSession);
    session2.once("error", removeSession);
    let entry = [session2, options];
    authoritySessions ? authoritySessions.push(entry) : authoritySessions = this.sessions[authority] = [entry];
    return session2;
  }
};
var Http2Sessions_default = Http2Sessions;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/callbackify.js
var callbackify = (fn, reducer) => {
  return utils_default.isAsyncFn(fn) ? function(...args) {
    const cb = args.pop();
    fn.apply(this, args).then((value) => {
      try {
        reducer ? cb(null, ...reducer(value)) : cb(null, value);
      } catch (err) {
        cb(err);
      }
    }, cb);
  } : fn;
};
var callbackify_default = callbackify;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/shouldBypassProxy.js
var LOOPBACK_HOSTNAMES = /* @__PURE__ */ new Set(["localhost", "0.0.0.0"]);
var trimTrailingDots = (value) => {
  let end = value.length;
  while (end && value.charCodeAt(end - 1) === 46) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
};
var isIPv4Loopback = (host) => {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  if (parts[0] !== "127") return false;
  return parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
};
var parseIPv4Octet = (text) => {
  if (/^0[xX][0-9a-fA-F]+$/.test(text)) {
    const n = parseInt(text.slice(2), 16);
    return Number.isFinite(n) ? n : null;
  }
  if (text.length > 1 && /^0[0-7]+$/.test(text)) {
    const n = parseInt(text, 8);
    return Number.isFinite(n) ? n : null;
  }
  if (text.length > 1 && /^0[0-9]+$/.test(text)) {
    return null;
  }
  if (/^[0-9]+$/.test(text)) {
    const n = parseInt(text, 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
var normalizeIPAddress = (host) => {
  if (typeof host !== "string" || !host || host.indexOf(":") !== -1) {
    return host;
  }
  let h = host;
  if (h.charAt(0) === "[" && h.charAt(h.length - 1) === "]") {
    h = h.slice(1, -1);
  }
  h = trimTrailingDots(h);
  if (!/^[0-9.xXa-fA-F]+$/.test(h)) return host;
  const parts = h.split(".");
  if (parts.some((p) => p === "")) return host;
  if (parts.length === 4) {
    const octets = parts.map(parseIPv4Octet);
    if (octets.some((n) => n === null || n < 0 || n > 255)) return host;
    return octets.join(".");
  }
  if (parts.length > 4) {
    return host;
  }
  if (parts.length === 1) return host;
  const literalOctets = parts.slice(0, -1);
  const tail = parts[parts.length - 1];
  const tailSlots = 4 - literalOctets.length;
  const tailValue = parseIPv4Octet(tail);
  if (tailValue === null) return host;
  const maxTail = (1 << 8 * tailSlots) - 1;
  if (tailValue < 0 || tailValue > maxTail) return host;
  const tailOctets = new Array(tailSlots).fill(0);
  for (let i = tailSlots - 1, v = tailValue; i >= 0; i--, v >>= 8) {
    tailOctets[i] = v & 255;
  }
  const literal = literalOctets.map(parseIPv4Octet);
  if (literal.some((n) => n === null || n < 0 || n > 255)) return host;
  return [...literal, ...tailOctets].join(".");
};
var isIPv6ZeroGroup = (group) => /^0{1,4}$/.test(group);
var isIPv6Unspecified = (host) => {
  if (host === "::") return true;
  const compressionIndex = host.indexOf("::");
  if (compressionIndex !== -1) {
    if (compressionIndex !== host.lastIndexOf("::")) return false;
    const left = host.slice(0, compressionIndex);
    const right = host.slice(compressionIndex + 2);
    const leftGroups = left ? left.split(":") : [];
    const rightGroups = right ? right.split(":") : [];
    const explicitGroups = leftGroups.length + rightGroups.length;
    return explicitGroups < 8 && leftGroups.every(isIPv6ZeroGroup) && rightGroups.every(isIPv6ZeroGroup);
  }
  const groups = host.split(":");
  return groups.length === 8 && groups.every(isIPv6ZeroGroup);
};
var isIPv6Loopback = (host) => {
  if (host === "::1") return true;
  const v4MappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4MappedDotted) return isIPv4Loopback(v4MappedDotted[1]);
  const v4MappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4MappedHex) {
    const high = parseInt(v4MappedHex[1], 16);
    return high >= 32512 && high <= 32767;
  }
  const groups = host.split(":");
  if (groups.length === 8) {
    for (let i = 0; i < 7; i++) {
      if (!/^0+$/.test(groups[i])) return false;
    }
    return /^0*1$/.test(groups[7]);
  }
  return false;
};
var isLoopback = (host) => {
  if (!host) return false;
  if (LOOPBACK_HOSTNAMES.has(host)) return true;
  if (isIPv4Loopback(host)) return true;
  if (isIPv6Unspecified(host)) return true;
  return isIPv6Loopback(host);
};
var DEFAULT_PORTS2 = {
  http: 80,
  https: 443,
  ws: 80,
  wss: 443,
  ftp: 21
};
var parseNoProxyEntry = (entry) => {
  let entryHost = entry;
  let entryPort = 0;
  if (entryHost.charAt(0) === "[") {
    const bracketIndex = entryHost.indexOf("]");
    if (bracketIndex !== -1) {
      const host = entryHost.slice(1, bracketIndex);
      const rest = entryHost.slice(bracketIndex + 1);
      if (rest.charAt(0) === ":" && /^\d+$/.test(rest.slice(1))) {
        entryPort = Number.parseInt(rest.slice(1), 10);
      }
      return [host, entryPort];
    }
  }
  const firstColon = entryHost.indexOf(":");
  const lastColon = entryHost.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon && /^\d+$/.test(entryHost.slice(lastColon + 1))) {
    entryPort = Number.parseInt(entryHost.slice(lastColon + 1), 10);
    entryHost = entryHost.slice(0, lastColon);
  }
  return [entryHost, entryPort];
};
var IPV4_MAPPED_DOTTED_RE = /^(?:::|(?:0{1,4}:){1,4}:|(?:0{1,4}:){5})ffff:(\d+\.\d+\.\d+\.\d+)$/i;
var IPV4_MAPPED_HEX_RE = /^(?:::|(?:0{1,4}:){1,4}:|(?:0{1,4}:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;
var unmapIPv4MappedIPv6 = (host) => {
  if (typeof host !== "string" || host.indexOf(":") === -1) return host;
  const dotted = host.match(IPV4_MAPPED_DOTTED_RE);
  if (dotted) return dotted[1];
  const hex = host.match(IPV4_MAPPED_HEX_RE);
  if (hex) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return host;
};
var IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
var ipv4ToBytes = (host) => {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => IPV4_OCTET_RE.test(part) && Number(part) <= 255) ? parts.map(Number) : null;
};
var IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/i;
var ipv6ToBytes = (host) => {
  const halves = host.split("::");
  if (halves.length > 2) {
    return null;
  }
  const groups = halves[0] ? halves[0].split(":") : [];
  if (halves.length === 2) {
    const rear = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - groups.length - rear.length;
    if (missing < 1) {
      return null;
    }
    groups.push(...new Array(missing).fill("0"), ...rear);
  }
  if (groups.length !== 8 || groups.some((group) => !IPV6_GROUP_RE.test(group))) {
    return null;
  }
  return groups.flatMap((group) => {
    const value = Number.parseInt(group, 16);
    return [value >> 8 & 255, value & 255];
  });
};
var ipToBytes = (host) => {
  if (typeof host !== "string" || !host) {
    return null;
  }
  return host.indexOf(":") !== -1 ? ipv6ToBytes(host) : ipv4ToBytes(host);
};
var normalizeNoProxyHost = (hostname) => {
  if (!hostname) {
    return hostname;
  }
  if (hostname.charAt(0) === "[" && hostname.charAt(hostname.length - 1) === "]") {
    hostname = hostname.slice(1, -1);
  }
  const trimmed = trimTrailingDots(hostname);
  const ipv4 = normalizeIPAddress(trimmed);
  if (ipv4 !== trimmed) {
    return ipv4;
  }
  return unmapIPv4MappedIPv6(trimmed);
};
var normalizeCidrBase = (input) => {
  let base = input;
  const startsBracket = base.charAt(0) === "[";
  const endsBracket = base.charAt(base.length - 1) === "]";
  const hasBracket = base.includes("[") || base.includes("]");
  if (startsBracket || endsBracket) {
    if (!startsBracket || !endsBracket) {
      return null;
    }
    base = base.slice(1, -1);
    if (base.indexOf(":") === -1 || base.includes("[") || base.includes("]")) {
      return null;
    }
  } else if (hasBracket) {
    return null;
  }
  if (!base || base.charAt(base.length - 1) === ".") {
    return null;
  }
  const wasIPv6 = base.indexOf(":") !== -1;
  if (wasIPv6) {
    try {
      base = new URL(`http://[${base}]/`).hostname.slice(1, -1);
    } catch (_err) {
      return null;
    }
  } else {
    base = normalizeIPAddress(base);
    if (!ipv4ToBytes(base)) {
      return null;
    }
  }
  return { normalized: unmapIPv4MappedIPv6(base), wasIPv6 };
};
var CIDR_ENTRY_RE = /^(.+)\/(0|[1-9]\d{0,2})$/;
var parseCidrEntry = (entry) => {
  if (entry.indexOf("/") === -1) {
    return void 0;
  }
  const match = CIDR_ENTRY_RE.exec(entry);
  if (!match) {
    return null;
  }
  let prefix = Number(match[2]);
  const parsedBase = normalizeCidrBase(match[1]);
  if (!parsedBase) {
    return null;
  }
  const { normalized, wasIPv6 } = parsedBase;
  if (wasIPv6 && normalized.indexOf(":") === -1) {
    if (prefix < 96) {
      return null;
    }
    prefix -= 96;
  }
  const bytes = ipToBytes(normalized);
  if (!bytes || prefix > bytes.length * 8) {
    return null;
  }
  return { bytes, prefix };
};
var isInSubnet = (addressBytes, networkBytes, prefix) => {
  const fullBytes = prefix >> 3;
  for (let i = 0; i < fullBytes; i++) {
    if (addressBytes[i] !== networkBytes[i]) {
      return false;
    }
  }
  const remainingBits = prefix & 7;
  if (remainingBits) {
    const mask = 255 << 8 - remainingBits & 255;
    if ((addressBytes[fullBytes] & mask) !== (networkBytes[fullBytes] & mask)) {
      return false;
    }
  }
  return true;
};
function shouldBypassProxy(location) {
  let parsed;
  try {
    parsed = new URL(location);
  } catch (_err) {
    return false;
  }
  const noProxy = (process.env.no_proxy || process.env.NO_PROXY || "").toLowerCase();
  if (!noProxy) {
    return false;
  }
  if (noProxy === "*") {
    return true;
  }
  const port = Number.parseInt(parsed.port, 10) || DEFAULT_PORTS2[parsed.protocol.split(":", 1)[0]] || 0;
  const hostname = normalizeNoProxyHost(parsed.hostname.toLowerCase());
  const hostnameBytes = ipToBytes(hostname);
  return noProxy.split(/[\s,]+/).some((entry) => {
    if (!entry) {
      return false;
    }
    if (entry === "*") {
      return true;
    }
    const cidr = parseCidrEntry(entry);
    if (cidr !== void 0) {
      return cidr !== null && !!hostnameBytes && hostnameBytes.length === cidr.bytes.length && isInSubnet(hostnameBytes, cidr.bytes, cidr.prefix);
    }
    let [entryHost, entryPort] = parseNoProxyEntry(entry);
    entryHost = normalizeNoProxyHost(entryHost);
    if (!entryHost) {
      return false;
    }
    if (entryPort && entryPort !== port) {
      return false;
    }
    if (entryHost.charAt(0) === "*") {
      entryHost = entryHost.slice(1);
    }
    if (entryHost.charAt(0) === ".") {
      return hostname.endsWith(entryHost);
    }
    return hostname === entryHost || isLoopback(hostname) && isLoopback(entryHost);
  });
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/speedometer.js
function speedometer(samplesCount, min) {
  samplesCount = samplesCount || 10;
  const bytes = new Array(samplesCount);
  const timestamps = new Array(samplesCount);
  let head = 0;
  let tail = 0;
  let firstSampleTS;
  min = min !== void 0 ? min : 1e3;
  return function push(chunkLength) {
    const now = Date.now();
    const startedAt = timestamps[tail];
    if (!firstSampleTS) {
      firstSampleTS = now;
    }
    bytes[head] = chunkLength;
    timestamps[head] = now;
    let i = tail;
    let bytesCount = 0;
    while (i !== head) {
      bytesCount += bytes[i++];
      i = i % samplesCount;
    }
    head = (head + 1) % samplesCount;
    if (head === tail) {
      tail = (tail + 1) % samplesCount;
    }
    if (now - firstSampleTS < min) {
      return;
    }
    const passed2 = startedAt && now - startedAt;
    return passed2 ? Math.round(bytesCount * 1e3 / passed2) : void 0;
  };
}
var speedometer_default = speedometer;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/throttle.js
function throttle(fn, freq) {
  let timestamp = 0;
  let threshold = 1e3 / freq;
  let lastArgs;
  let timer;
  const invoke2 = (args, now = Date.now()) => {
    timestamp = now;
    lastArgs = null;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    fn(...args);
  };
  const throttled = (...args) => {
    const now = Date.now();
    const passed2 = now - timestamp;
    if (passed2 >= threshold) {
      invoke2(args, now);
    } else {
      lastArgs = args;
      if (!timer) {
        timer = setTimeout(() => {
          timer = null;
          invoke2(lastArgs);
        }, threshold - passed2);
      }
    }
  };
  const flush = () => lastArgs && invoke2(lastArgs);
  const flushWith = (...args) => invoke2(args);
  return [throttled, flush, flushWith];
}
var throttle_default = throttle;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/progressEventReducer.js
var progressEventReducer = (listener, isDownloadStream, freq = 3) => {
  let bytesNotified = 0;
  const _speedometer = speedometer_default(50, 250);
  return throttle_default((e) => {
    if (!e || !utils_default.isNumber(e.loaded)) {
      return;
    }
    const rawLoaded = e.loaded;
    const total = e.lengthComputable ? e.total : void 0;
    const loaded = Math.max(0, total != null ? Math.min(rawLoaded, total) : rawLoaded);
    const progressBytes = Math.max(0, loaded - bytesNotified);
    const rate = _speedometer(progressBytes);
    bytesNotified = Math.max(bytesNotified, loaded);
    const data = {
      loaded,
      total,
      progress: total ? loaded / total : void 0,
      bytes: progressBytes,
      rate: rate ? rate : void 0,
      estimated: rate && total ? (total - loaded) / rate : void 0,
      event: e,
      lengthComputable: total != null,
      [isDownloadStream ? "download" : "upload"]: true
    };
    listener(data);
  }, freq);
};
var progressEventDecorator = (total, throttled) => {
  const lengthComputable = total != null;
  return [
    (loaded) => throttled[0]({
      lengthComputable,
      total,
      loaded
    }),
    throttled[1]
  ];
};
var asyncDecorator = (fn, scheduler = utils_default.asap) => (...args) => scheduler(() => fn(...args));

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/estimateDataURLDecodedBytes.js
var isHexDigit = (charCode) => charCode >= 48 && charCode <= 57 || charCode >= 65 && charCode <= 70 || charCode >= 97 && charCode <= 102;
var isPercentEncodedByte = (str, i, len) => i + 2 < len && isHexDigit(str.charCodeAt(i + 1)) && isHexDigit(str.charCodeAt(i + 2));
var hexValue = (charCode) => charCode <= 57 ? charCode - 48 : (charCode & 223) - 55;
var isBase64Char = (charCode) => charCode >= 65 && charCode <= 90 || // A-Z
charCode >= 97 && charCode <= 122 || // a-z
charCode >= 48 && charCode <= 57 || // 0-9
charCode === 43 || // +
charCode === 47 || // /
charCode === 45 || // - (base64url)
charCode === 95;
var isBase64Whitespace = (charCode) => charCode === 9 || charCode === 10 || charCode === 12 || charCode === 13 || charCode === 32;
var base64Bytes = (significant) => {
  const groups = Math.floor(significant / 4);
  const remainder = significant % 4;
  return groups * 3 + (remainder === 2 ? 1 : remainder === 3 ? 2 : 0);
};
var estimateBase64BufferAllocation = (body) => {
  const len = body.length;
  let padding = 0;
  if (len > 0 && body.charCodeAt(len - 1) === 61) {
    padding++;
    if (len > 1 && body.charCodeAt(len - 2) === 61) {
      padding++;
    }
  }
  return Math.floor((len - padding) * 3 / 4);
};
var estimatePercentDecodedBase64Bytes = (body) => {
  const len = body.length;
  let significant = 0;
  let padding = 0;
  let invalid = false;
  for (let i = 0; i < len; i++) {
    let code = body.charCodeAt(i);
    if (code === 37 && isPercentEncodedByte(body, i, len)) {
      code = hexValue(body.charCodeAt(i + 1)) * 16 + hexValue(body.charCodeAt(i + 2));
      i += 2;
    }
    if (isBase64Whitespace(code)) {
      continue;
    }
    if (code === 61) {
      padding++;
      continue;
    }
    if (!isBase64Char(code) || padding > 0) {
      invalid = true;
      continue;
    }
    significant++;
  }
  if (invalid || padding > 2 || padding > 0 && (significant + padding) % 4 !== 0 || significant % 4 === 1) {
    return estimateBase64BufferAllocation(body);
  }
  return base64Bytes(significant);
};
var estimateDataURLBytes = (url2, estimateBase64) => {
  if (!url2 || typeof url2 !== "string") return 0;
  if (!url2.startsWith("data:")) return 0;
  const comma = url2.indexOf(",");
  if (comma < 0) return 0;
  const meta = url2.slice(5, comma);
  const body = url2.slice(comma + 1);
  const isBase64 = /;base64/i.test(meta);
  if (isBase64) {
    return estimateBase64(body);
  }
  let bytes = 0;
  for (let i = 0, len = body.length; i < len; i++) {
    const c = body.charCodeAt(i);
    if (c === 37 && isPercentEncodedByte(body, i, len)) {
      bytes += 1;
      i += 2;
    } else if (c < 128) {
      bytes += 1;
    } else if (c < 2048) {
      bytes += 2;
    } else if (c >= 55296 && c <= 56319 && i + 1 < len) {
      const next = body.charCodeAt(i + 1);
      if (next >= 56320 && next <= 57343) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
};
function estimateDataURLDecodedBytes(url2) {
  const fragmentIndex = typeof url2 === "string" ? url2.indexOf("#") : -1;
  return estimateDataURLBytes(
    fragmentIndex === -1 ? url2 : url2.slice(0, fragmentIndex),
    estimatePercentDecodedBase64Bytes
  );
}
function estimateDataURLBufferAllocation(url2) {
  return estimateDataURLBytes(url2, estimateBase64BufferAllocation);
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/http.js
var zlibOptions = {
  flush: zlib.constants.Z_SYNC_FLUSH,
  finishFlush: zlib.constants.Z_SYNC_FLUSH
};
var brotliOptions = {
  flush: zlib.constants.BROTLI_OPERATION_FLUSH,
  finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH
};
var zstdOptions = {
  flush: zlib.constants.ZSTD_e_flush,
  finishFlush: zlib.constants.ZSTD_e_flush
};
var isBrotliSupported = utils_default.isFunction(zlib.createBrotliDecompress);
var isZstdSupported = utils_default.isFunction(zlib.createZstdDecompress);
var ACCEPT_ENCODING = "gzip, compress, deflate" + (isBrotliSupported ? ", br" : "");
var ACCEPT_ENCODING_WITH_ZSTD = ACCEPT_ENCODING + (isZstdSupported ? ", zstd" : "");
var scheduleProgress = typeof process !== "undefined" && process.nextTick ? process.nextTick.bind(process) : utils_default.asap;
var { http: httpFollow, https: httpsFollow } = import_follow_redirects.default;
var isHttps = /https:?/;
var kAxiosSocketListener = Symbol("axios.http.socketListener");
var kAxiosCurrentReq = Symbol("axios.http.currentReq");
function handleSocketError(err) {
  const current2 = this[kAxiosCurrentReq];
  if (current2 && !current2.destroyed) {
    current2.destroy(err);
  }
}
var kAxiosInstalledTunnel = Symbol("axios.http.installedTunnel");
var tunnelingAgentCache = /* @__PURE__ */ new Map();
var tunnelingAgentCacheUser = /* @__PURE__ */ new WeakMap();
var NODE_NATIVE_ENV_PROXY_SUPPORT = {
  22: 21,
  24: 5
};
function isNodeNativeEnvProxySupported(nodeVersion = process.versions && process.versions.node) {
  if (!nodeVersion) {
    return false;
  }
  const [major, minor] = nodeVersion.split(".").map((part) => Number(part));
  if (!Number.isInteger(major) || !Number.isInteger(minor)) {
    return false;
  }
  if (major > 24) {
    return true;
  }
  return NODE_NATIVE_ENV_PROXY_SUPPORT[major] != null && minor >= NODE_NATIVE_ENV_PROXY_SUPPORT[major];
}
function isNodeEnvProxyEnabled(agent, nodeVersion = process.versions && process.versions.node) {
  if (!isNodeNativeEnvProxySupported(nodeVersion)) {
    return false;
  }
  const agentOptions = agent && agent.options;
  return Boolean(
    agentOptions && utils_default.hasOwnProp(agentOptions, "proxyEnv") && agentOptions.proxyEnv != null
  );
}
function getProxyEnvAgent(options, configHttpAgent, configHttpsAgent) {
  return isHttps.test(options.protocol) ? configHttpsAgent || https.globalAgent : configHttpAgent || http.globalAgent;
}
function getTunnelingAgent(agentOptions, userHttpsAgent) {
  const key = agentOptions.protocol + "//" + agentOptions.hostname + ":" + (agentOptions.port || "") + "#" + (agentOptions.auth || "");
  const cache = userHttpsAgent ? tunnelingAgentCacheUser.get(userHttpsAgent) || tunnelingAgentCacheUser.set(userHttpsAgent, /* @__PURE__ */ new Map()).get(userHttpsAgent) : tunnelingAgentCache;
  let agent = cache.get(key);
  if (agent) return agent;
  const merged = userHttpsAgent && userHttpsAgent.options ? { ...userHttpsAgent.options, ...agentOptions } : agentOptions;
  agent = new import_https_proxy_agent.default(merged);
  if (userHttpsAgent && userHttpsAgent.options) {
    const originTLSOptions = { ...userHttpsAgent.options };
    const callback = agent.callback;
    agent.callback = function axiosTunnelingAgentCallback(req, opts) {
      return callback.call(this, req, { ...originTLSOptions, ...opts });
    };
  }
  agent[kAxiosInstalledTunnel] = true;
  cache.set(key, agent);
  return agent;
}
var supportedProtocols = platform_default.protocols.map((protocol) => {
  return protocol + ":";
});
var decodeURIComponentSafe = (value) => {
  if (!utils_default.isString(value)) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch (error) {
    return value;
  }
};
var flushOnFinish = (stream4, [throttled, flush]) => {
  stream4.on("end", flush).on("error", flush);
  return throttled;
};
var http2Sessions = new Http2Sessions_default();
function dispatchBeforeRedirect(options, responseDetails, requestDetails) {
  if (options.beforeRedirects.proxy) {
    options.beforeRedirects.proxy(options);
  }
  if (options.beforeRedirects.auth) {
    options.beforeRedirects.auth(options);
  }
  if (options.beforeRedirects.sensitiveHeaders) {
    options.beforeRedirects.sensitiveHeaders(options, requestDetails);
  }
  if (options.beforeRedirects.config) {
    options.beforeRedirects.config(options, responseDetails, requestDetails);
  }
}
function stripMatchingHeaders(headers, sensitiveSet) {
  if (!headers) {
    return;
  }
  Object.keys(headers).forEach((header) => {
    if (sensitiveSet.has(header.toLowerCase())) {
      delete headers[header];
    }
  });
}
function isSameOriginRedirect(redirectOptions, requestDetails) {
  if (!requestDetails) {
    return false;
  }
  try {
    return new URL(requestDetails.url).origin === new URL(redirectOptions.href).origin;
  } catch (e) {
    return false;
  }
}
function setProxy(options, configProxy, location, isRedirect, configHttpsAgent, configHttpAgent, allowEnvProxy = true) {
  let proxy = configProxy;
  const proxyEnvAgent = getProxyEnvAgent(options, configHttpAgent, configHttpsAgent);
  if (!proxy && proxy !== false && allowEnvProxy && !isNodeEnvProxyEnabled(proxyEnvAgent)) {
    const proxyUrl = getProxyForUrl(location);
    if (proxyUrl) {
      if (!shouldBypassProxy(location)) {
        proxy = new URL(proxyUrl);
      }
    }
  }
  if (isRedirect && options.headers) {
    for (const name of Object.keys(options.headers)) {
      if (name.toLowerCase() === "proxy-authorization") {
        delete options.headers[name];
      }
    }
  }
  if (isRedirect && options.agent && options.agent[kAxiosInstalledTunnel]) {
    options.agent = void 0;
  }
  if (proxy) {
    const isProxyURL = proxy instanceof URL;
    const readProxyField = (key) => isProxyURL || utils_default.hasOwnProp(proxy, key) ? proxy[key] : void 0;
    const proxyUsername = readProxyField("username");
    const proxyPassword = readProxyField("password");
    let proxyAuth = utils_default.hasOwnProp(proxy, "auth") ? proxy.auth : void 0;
    if (proxyUsername) {
      proxyAuth = (proxyUsername || "") + ":" + (proxyPassword || "");
    }
    if (proxyAuth) {
      const authIsObject = typeof proxyAuth === "object";
      const authUsername = authIsObject && utils_default.hasOwnProp(proxyAuth, "username") ? proxyAuth.username : void 0;
      const authPassword = authIsObject && utils_default.hasOwnProp(proxyAuth, "password") ? proxyAuth.password : void 0;
      const validProxyAuth = Boolean(authUsername || authPassword);
      if (validProxyAuth) {
        proxyAuth = (authUsername || "") + ":" + (authPassword || "");
      } else if (authIsObject) {
        throw new AxiosError_default("Invalid proxy authorization", AxiosError_default.ERR_BAD_OPTION, { proxy });
      }
    }
    const targetIsHttps = isHttps.test(options.protocol);
    if (targetIsHttps) {
      if (!(configHttpsAgent instanceof import_https_proxy_agent.default)) {
        const proxyHost = readProxyField("hostname") || readProxyField("host");
        const proxyPort = readProxyField("port");
        const rawProxyProtocol = readProxyField("protocol");
        const normalizedProtocol = rawProxyProtocol ? rawProxyProtocol.includes(":") ? rawProxyProtocol : `${rawProxyProtocol}:` : "http:";
        const proxyHostForURL = proxyHost && proxyHost.includes(":") && !proxyHost.startsWith("[") ? `[${proxyHost}]` : proxyHost;
        const proxyURL = new URL(
          `${normalizedProtocol}//${proxyHostForURL}${proxyPort ? ":" + proxyPort : ""}`
        );
        const agentOptions = {
          protocol: proxyURL.protocol,
          hostname: proxyURL.hostname.replace(/^\[|\]$/g, ""),
          port: proxyURL.port,
          auth: proxyAuth && typeof proxyAuth === "string" ? proxyAuth : void 0
        };
        if (proxyURL.protocol === "https:") {
          agentOptions.ALPNProtocols = ["http/1.1"];
        }
        const tunnelingAgent = getTunnelingAgent(agentOptions, configHttpsAgent);
        options.agent = tunnelingAgent;
        if (options.agents) {
          options.agents.https = tunnelingAgent;
        }
      }
    } else {
      if (proxyAuth) {
        const base64 = Buffer.from(proxyAuth, "utf8").toString("base64");
        options.headers["Proxy-Authorization"] = "Basic " + base64;
      }
      let hasUserHostHeader = false;
      for (const name of Object.keys(options.headers)) {
        if (name.toLowerCase() === "host") {
          hasUserHostHeader = true;
          break;
        }
      }
      if (!hasUserHostHeader) {
        options.headers.host = options.hostname + (options.port ? ":" + options.port : "");
      }
      const proxyHost = readProxyField("hostname") || readProxyField("host");
      options.hostname = proxyHost;
      options.host = proxyHost;
      options.port = readProxyField("port");
      options.path = location;
      const proxyProtocol = readProxyField("protocol");
      if (proxyProtocol) {
        options.protocol = proxyProtocol.includes(":") ? proxyProtocol : `${proxyProtocol}:`;
      }
    }
  }
  options.beforeRedirects.proxy = function beforeRedirect(redirectOptions) {
    setProxy(
      redirectOptions,
      configProxy,
      redirectOptions.href,
      true,
      configHttpsAgent,
      configHttpAgent,
      allowEnvProxy
    );
  };
  return Boolean(
    proxy || configProxy !== false && allowEnvProxy && isNodeEnvProxyEnabled(proxyEnvAgent)
  );
}
var isHttpAdapterSupported = typeof process !== "undefined" && utils_default.kindOf(process) === "process";
var wrapAsync = (asyncExecutor) => {
  return new Promise((resolve, reject) => {
    let onDone;
    let isDone;
    const done = (value, isRejected) => {
      if (isDone) return;
      isDone = true;
      onDone && onDone(value, isRejected);
    };
    const _resolve = (value) => {
      done(value);
      resolve(value);
    };
    const _reject = (reason) => {
      done(reason, true);
      reject(reason);
    };
    asyncExecutor(_resolve, _reject, (onDoneHandler) => onDone = onDoneHandler).catch(_reject);
  });
};
var resolveFamily = ({ address, family }) => {
  if (!utils_default.isString(address)) {
    throw new AxiosError_default("address must be a string", AxiosError_default.ERR_BAD_OPTION_VALUE);
  }
  return {
    address,
    family: family || (address.indexOf(".") < 0 ? 6 : 4)
  };
};
var buildAddressEntry = (address, family) => resolveFamily(utils_default.isObject(address) ? address : { address, family });
var normalizedLookupCache = /* @__PURE__ */ new WeakMap();
var normalizeLookup = (lookup) => {
  let normalized = normalizedLookupCache.get(lookup);
  if (normalized) {
    return normalized;
  }
  const callbackLookup = callbackify_default(lookup, (value) => utils_default.isArray(value) ? value : [value]);
  normalized = (hostname, opt, cb) => {
    callbackLookup(hostname, opt, (err, arg0, arg1) => {
      if (err) {
        return cb(err);
      }
      let addresses;
      try {
        addresses = utils_default.isArray(arg0) ? arg0.map((addr) => buildAddressEntry(addr)) : [buildAddressEntry(arg0, arg1)];
      } catch (error) {
        return cb(error);
      }
      opt.all ? cb(err, addresses) : cb(err, addresses[0].address, addresses[0].family);
    });
  };
  normalizedLookupCache.set(lookup, normalized);
  return normalized;
};
var http2Transport = {
  request(options, cb) {
    const authority = options.protocol + "//" + options.hostname + ":" + (options.port || (options.protocol === "https:" ? 443 : 80));
    const { http2Options, headers } = options;
    const session2 = http2Sessions.getSession(authority, http2Options);
    const { HTTP2_HEADER_SCHEME, HTTP2_HEADER_METHOD, HTTP2_HEADER_PATH, HTTP2_HEADER_STATUS } = http22.constants;
    const http2Headers = {
      [HTTP2_HEADER_SCHEME]: options.protocol.replace(":", ""),
      [HTTP2_HEADER_METHOD]: options.method,
      [HTTP2_HEADER_PATH]: options.path
    };
    utils_default.forEach(headers, (header, name) => {
      name.charAt(0) !== ":" && (http2Headers[name] = header);
    });
    const req = session2.request(http2Headers);
    req.once("response", (responseHeaders) => {
      const response = req;
      responseHeaders = Object.assign({}, responseHeaders);
      const status2 = responseHeaders[HTTP2_HEADER_STATUS];
      delete responseHeaders[HTTP2_HEADER_STATUS];
      response.headers = responseHeaders;
      response.statusCode = +status2;
      cb(response);
    });
    return req;
  }
};
var http_default = isHttpAdapterSupported && function httpAdapter(config) {
  return wrapAsync(async function dispatchHttpRequest(resolve, reject, onDone) {
    const own2 = (key) => utils_default.getSafeProp(config, key);
    const transitional2 = own2("transitional") || transitional_default;
    let data = own2("data");
    let lookup = own2("lookup");
    let family = own2("family");
    let httpVersion = own2("httpVersion");
    if (httpVersion === void 0) httpVersion = 1;
    const rawHttpVersion = httpVersion;
    let http2Options = own2("http2Options");
    const httpAgent = own2("httpAgent");
    const httpsAgent = own2("httpsAgent");
    const configProxy = own2("proxy");
    const responseType = own2("responseType");
    const responseEncoding = own2("responseEncoding");
    const socketPath = own2("socketPath");
    const method = own2("method").toUpperCase();
    const maxRedirects = own2("maxRedirects");
    const maxBodyLength = own2("maxBodyLength");
    const maxContentLength = own2("maxContentLength");
    const decompress = own2("decompress");
    let isDone;
    let rejected = false;
    let req;
    let connectPhaseTimer;
    try {
      httpVersion = +httpVersion;
    } catch (err) {
      throw new AxiosError_default(
        "Invalid protocol version: value is not a number",
        AxiosError_default.ERR_BAD_OPTION_VALUE,
        config
      );
    }
    if (Number.isNaN(httpVersion)) {
      throw new AxiosError_default(
        `Invalid protocol version: '${rawHttpVersion}' is not a number`,
        AxiosError_default.ERR_BAD_OPTION_VALUE,
        config
      );
    }
    if (httpVersion !== 1 && httpVersion !== 2) {
      throw new AxiosError_default(
        `Unsupported protocol version '${httpVersion}'`,
        AxiosError_default.ERR_BAD_OPTION_VALUE,
        config
      );
    }
    const isHttp2 = httpVersion === 2;
    if (lookup) {
      lookup = normalizeLookup(lookup);
    }
    const abortEmitter = new EventEmitter();
    function abort(reason) {
      try {
        abortEmitter.emit(
          "abort",
          !reason || reason.type ? new CanceledError_default(null, config, req) : reason
        );
      } catch (err) {
      }
    }
    function clearConnectPhaseTimer() {
      if (connectPhaseTimer) {
        clearTimeout(connectPhaseTimer);
        connectPhaseTimer = null;
      }
    }
    function createTimeoutError() {
      const configTimeout = own2("timeout");
      let timeoutErrorMessage = configTimeout ? "timeout of " + configTimeout + "ms exceeded" : "timeout exceeded";
      const configTimeoutErrorMessage = own2("timeoutErrorMessage");
      if (configTimeoutErrorMessage) {
        timeoutErrorMessage = configTimeoutErrorMessage;
      }
      return new AxiosError_default(
        timeoutErrorMessage,
        transitional2.clarifyTimeoutError ? AxiosError_default.ETIMEDOUT : AxiosError_default.ECONNABORTED,
        config,
        req
      );
    }
    abortEmitter.once("abort", reject);
    const onFinished = () => {
      clearConnectPhaseTimer();
      if (config.cancelToken) {
        config.cancelToken.unsubscribe(abort);
      }
      if (config.signal) {
        config.signal.removeEventListener("abort", abort);
      }
      abortEmitter.removeAllListeners();
    };
    if (config.cancelToken || config.signal) {
      config.cancelToken && config.cancelToken.subscribe(abort);
      if (config.signal) {
        config.signal.aborted ? abort() : config.signal.addEventListener("abort", abort);
      }
    }
    onDone((response, isRejected) => {
      isDone = true;
      clearConnectPhaseTimer();
      if (isRejected) {
        rejected = true;
        onFinished();
        return;
      }
      const { data: data2 } = response;
      if (data2 instanceof stream3.Readable || data2 instanceof stream3.Duplex) {
        const offListeners = stream3.finished(data2, () => {
          offListeners();
          onFinished();
        });
      } else {
        onFinished();
      }
    });
    const fullPath = buildFullPath(own2("baseURL"), own2("url"), own2("allowAbsoluteUrls"), config);
    const urlBase = socketPath ? "http://localhost" : platform_default.hasBrowserEnv ? platform_default.origin : void 0;
    const parsed = new URL(fullPath, urlBase);
    const protocol = parsed.protocol || supportedProtocols[0];
    if (protocol === "data:") {
      if (maxContentLength > -1) {
        const dataUrl = String(own2("url") || fullPath || "");
        const estimated = estimateDataURLBufferAllocation(dataUrl);
        if (estimated > maxContentLength) {
          return reject(
            new AxiosError_default(
              "maxContentLength size of " + maxContentLength + " exceeded",
              AxiosError_default.ERR_BAD_RESPONSE,
              config
            )
          );
        }
      }
      let convertedData;
      if (method !== "GET") {
        return settle(resolve, reject, {
          status: 405,
          statusText: "method not allowed",
          headers: {},
          config
        });
      }
      try {
        convertedData = fromDataURI(own2("url"), responseType === "blob", {
          Blob: config.env && config.env.Blob
        });
      } catch (err) {
        throw AxiosError_default.from(err, AxiosError_default.ERR_BAD_REQUEST, config);
      }
      if (responseType === "text") {
        convertedData = convertedData.toString(responseEncoding);
        if (!responseEncoding || responseEncoding === "utf8") {
          convertedData = utils_default.stripBOM(convertedData);
        }
      } else if (responseType === "stream") {
        convertedData = stream3.Readable.from(convertedData);
      }
      return settle(resolve, reject, {
        data: convertedData,
        status: 200,
        statusText: "OK",
        headers: new AxiosHeaders_default(),
        config
      });
    }
    if (supportedProtocols.indexOf(protocol) === -1) {
      return reject(
        new AxiosError_default("Unsupported protocol " + protocol, AxiosError_default.ERR_BAD_REQUEST, config)
      );
    }
    const headers = AxiosHeaders_default.from(config.headers).normalize();
    headers.set("User-Agent", "axios/" + VERSION, false);
    const { onUploadProgress, onDownloadProgress } = config;
    const maxRate = config.maxRate;
    let maxUploadRate = void 0;
    let maxDownloadRate = void 0;
    if (utils_default.isSpecCompliantForm(data)) {
      const userBoundary = headers.getContentType(/boundary=([-_\w\d]{10,70})/i);
      data = formDataToStream_default(
        data,
        (formHeaders) => {
          headers.set(formHeaders);
        },
        {
          tag: `axios-${VERSION}-boundary`,
          boundary: userBoundary && userBoundary[1] || void 0
        }
      );
    } else if (utils_default.isFormData(data) && utils_default.isFunction(data.getHeaders) && data.getHeaders !== Object.prototype.getHeaders) {
      setFormDataHeaders(headers, data.getHeaders(), own2("formDataHeaderPolicy"));
      if (!headers.hasContentLength()) {
        try {
          const knownLength = await util3.promisify(data.getLength).call(data);
          Number.isFinite(knownLength) && knownLength >= 0 && headers.setContentLength(knownLength);
        } catch (e) {
        }
      }
    } else if (utils_default.isBlob(data) || utils_default.isFile(data)) {
      data.size && headers.setContentType(data.type || "application/octet-stream");
      headers.setContentLength(data.size || 0);
      data = stream3.Readable.from(readBlob_default(data));
    } else if (data && !utils_default.isStream(data)) {
      if (Buffer.isBuffer(data)) {
      } else if (utils_default.isArrayBuffer(data)) {
        data = Buffer.from(new Uint8Array(data));
      } else if (utils_default.isString(data)) {
        data = Buffer.from(data, "utf-8");
      } else {
        return reject(
          new AxiosError_default(
            "Data after transformation must be a string, an ArrayBuffer, a Buffer, or a Stream",
            AxiosError_default.ERR_BAD_REQUEST,
            config
          )
        );
      }
      headers.setContentLength(data.length, false);
      if (maxBodyLength > -1 && data.length > maxBodyLength) {
        return reject(
          new AxiosError_default(
            "Request body larger than maxBodyLength limit",
            AxiosError_default.ERR_BAD_REQUEST,
            config
          )
        );
      }
    }
    const contentLength = utils_default.toFiniteNumber(headers.getContentLength());
    if (utils_default.isArray(maxRate)) {
      maxUploadRate = maxRate[0];
      maxDownloadRate = maxRate[1];
    } else {
      maxUploadRate = maxDownloadRate = maxRate;
    }
    if (data && (onUploadProgress || maxUploadRate)) {
      if (!utils_default.isStream(data)) {
        data = stream3.Readable.from(data, { objectMode: false });
      }
      data = stream3.pipeline(
        [
          data,
          new AxiosTransformStream_default({
            maxRate: utils_default.toFiniteNumber(maxUploadRate)
          })
        ],
        utils_default.noop
      );
      onUploadProgress && data.on(
        "progress",
        flushOnFinish(
          data,
          progressEventDecorator(
            contentLength,
            progressEventReducer(asyncDecorator(onUploadProgress, scheduleProgress), false, 3)
          )
        )
      );
    }
    let auth = void 0;
    const configAuth = own2("auth");
    if (configAuth) {
      const username = utils_default.getSafeProp(configAuth, "username") || "";
      const password = utils_default.getSafeProp(configAuth, "password") || "";
      auth = username + ":" + password;
    }
    if (!auth && (parsed.username || parsed.password)) {
      const urlUsername = decodeURIComponentSafe(parsed.username);
      const urlPassword = decodeURIComponentSafe(parsed.password);
      auth = urlUsername + ":" + urlPassword;
    }
    auth && headers.delete("authorization");
    let path;
    try {
      path = buildURL(
        parsed.pathname + parsed.search,
        own2("params"),
        own2("paramsSerializer")
      ).replace(/^\?/, "");
    } catch (err) {
      return reject(
        AxiosError_default.from(err, AxiosError_default.ERR_BAD_REQUEST, config, null, null, {
          url: own2("url"),
          exists: true
        })
      );
    }
    headers.set(
      "Accept-Encoding",
      utils_default.hasOwnProp(transitional2, "advertiseZstdAcceptEncoding") && transitional2.advertiseZstdAcceptEncoding === true ? ACCEPT_ENCODING_WITH_ZSTD : ACCEPT_ENCODING,
      false
    );
    if (isHttp2 && lookup) {
      http2Options = Object.assign(/* @__PURE__ */ Object.create(null), http2Options, { lookup });
    }
    const options = Object.assign(/* @__PURE__ */ Object.create(null), {
      path,
      method,
      headers: toByteStringHeaderObject(headers),
      agents: { http: httpAgent, https: httpsAgent },
      auth,
      protocol,
      family,
      beforeRedirect: dispatchBeforeRedirect,
      beforeRedirects: /* @__PURE__ */ Object.create(null),
      http2Options,
      createConnection: void 0
    });
    !utils_default.isUndefined(lookup) && (options.lookup = lookup);
    let proxyApplied = false;
    if (socketPath) {
      if (typeof socketPath !== "string") {
        return reject(
          new AxiosError_default("socketPath must be a string", AxiosError_default.ERR_BAD_OPTION_VALUE, config)
        );
      }
      const allowedSocketPaths = own2("allowedSocketPaths");
      if (allowedSocketPaths != null) {
        const allowed = Array.isArray(allowedSocketPaths) ? allowedSocketPaths : [allowedSocketPaths];
        const resolvedSocket = resolvePath(socketPath);
        const isAllowed = allowed.some(
          (entry) => typeof entry === "string" && resolvePath(entry) === resolvedSocket
        );
        if (!isAllowed) {
          return reject(
            new AxiosError_default(
              `socketPath "${socketPath}" is not permitted by allowedSocketPaths`,
              AxiosError_default.ERR_BAD_OPTION_VALUE,
              config
            )
          );
        }
      }
      options.socketPath = socketPath;
    } else {
      options.hostname = parsed.hostname.startsWith("[") ? parsed.hostname.slice(1, -1) : parsed.hostname;
      options.port = parsed.port;
      proxyApplied = setProxy(
        options,
        configProxy,
        protocol + "//" + parsed.hostname + (parsed.port ? ":" + parsed.port : "") + options.path,
        false,
        httpsAgent,
        httpAgent,
        // The HTTP/2 transport connects independently of HTTP/1 agents, so it
        // cannot apply either axios-resolved or agent-local environment proxies.
        // Explicit proxy config is still processed and rejected below.
        !isHttp2
      );
    }
    let transport;
    let isNativeTransport = false;
    let transportEnforcesMaxBodyLength = false;
    const isHttpsRequest = isHttps.test(options.protocol);
    if (options.agent == null) {
      options.agent = isHttpsRequest ? httpsAgent : httpAgent;
    }
    if (isHttp2) {
      if (proxyApplied) {
        return reject(
          new AxiosError_default(
            "HTTP/2 requests with a proxy are not supported",
            AxiosError_default.ERR_NOT_SUPPORT,
            config
          )
        );
      }
      transport = http2Transport;
    } else {
      const configTransport = own2("transport");
      if (configTransport) {
        transport = configTransport;
      } else if (maxRedirects === 0) {
        transport = isHttpsRequest ? https : http;
        isNativeTransport = true;
      } else {
        transportEnforcesMaxBodyLength = true;
        options.sensitiveHeaders = [];
        if (maxRedirects) {
          options.maxRedirects = maxRedirects;
        }
        const configBeforeRedirect = own2("beforeRedirect");
        if (configBeforeRedirect) {
          options.beforeRedirects.config = configBeforeRedirect;
        }
        if (auth) {
          const requestOrigin = parsed.origin;
          const authToRestore = auth;
          options.beforeRedirects.auth = function beforeRedirectAuth(redirectOptions) {
            try {
              if (new URL(redirectOptions.href).origin === requestOrigin) {
                redirectOptions.auth = authToRestore;
              }
            } catch (e) {
            }
          };
        }
        const sensitiveHeaders = own2("sensitiveHeaders");
        if (sensitiveHeaders != null) {
          if (!utils_default.isArray(sensitiveHeaders)) {
            return reject(
              new AxiosError_default(
                "sensitiveHeaders must be an array of strings",
                AxiosError_default.ERR_BAD_OPTION_VALUE,
                config
              )
            );
          }
          const sensitiveSet = /* @__PURE__ */ new Set();
          for (const header of sensitiveHeaders) {
            if (!utils_default.isString(header)) {
              return reject(
                new AxiosError_default(
                  "sensitiveHeaders must be an array of strings",
                  AxiosError_default.ERR_BAD_OPTION_VALUE,
                  config
                )
              );
            }
            sensitiveSet.add(header.toLowerCase());
          }
          if (sensitiveSet.size) {
            options.sensitiveHeaders = Array.from(sensitiveSet);
            options.beforeRedirects.sensitiveHeaders = function beforeRedirectSensitiveHeaders(redirectOptions, requestDetails) {
              if (!isSameOriginRedirect(redirectOptions, requestDetails)) {
                stripMatchingHeaders(redirectOptions.headers, sensitiveSet);
              }
            };
          }
        }
        transport = isHttpsRequest ? httpsFollow : httpFollow;
      }
    }
    if (maxBodyLength > -1) {
      options.maxBodyLength = maxBodyLength;
    } else {
      options.maxBodyLength = Infinity;
    }
    options.insecureHTTPParser = Boolean(own2("insecureHTTPParser"));
    req = transport.request(options, function handleResponse(res) {
      clearConnectPhaseTimer();
      if (req.destroyed) return;
      const streams = [res];
      const responseLength = utils_default.toFiniteNumber(res.headers["content-length"]);
      if (onDownloadProgress || maxDownloadRate) {
        const transformStream = new AxiosTransformStream_default({
          maxRate: utils_default.toFiniteNumber(maxDownloadRate)
        });
        onDownloadProgress && transformStream.on(
          "progress",
          flushOnFinish(
            transformStream,
            progressEventDecorator(
              responseLength,
              progressEventReducer(
                asyncDecorator(onDownloadProgress, scheduleProgress),
                true,
                3
              )
            )
          )
        );
        streams.push(transformStream);
      }
      let responseStream = res;
      const lastRequest = res.req || req;
      if (decompress !== false && res.headers["content-encoding"]) {
        if (method === "HEAD" || res.statusCode === 204) {
          delete res.headers["content-encoding"];
        }
        switch ((res.headers["content-encoding"] || "").toLowerCase()) {
          /*eslint default-case:0*/
          case "gzip":
          case "x-gzip":
          case "compress":
          case "x-compress":
            streams.push(zlib.createUnzip(zlibOptions));
            delete res.headers["content-encoding"];
            break;
          case "deflate":
            streams.push(new ZlibHeaderTransformStream_default());
            streams.push(zlib.createUnzip(zlibOptions));
            delete res.headers["content-encoding"];
            break;
          case "br":
            if (isBrotliSupported) {
              streams.push(zlib.createBrotliDecompress(brotliOptions));
              delete res.headers["content-encoding"];
            }
            break;
          case "zstd":
            if (isZstdSupported) {
              streams.push(zlib.createZstdDecompress(zstdOptions));
              delete res.headers["content-encoding"];
            }
            break;
        }
      }
      responseStream = streams.length > 1 ? stream3.pipeline(streams, utils_default.noop) : streams[0];
      const response = {
        status: res.statusCode,
        statusText: res.statusMessage,
        headers: new AxiosHeaders_default(res.headers),
        config,
        request: lastRequest
      };
      if (responseType === "stream") {
        if (maxContentLength > -1) {
          const limit = maxContentLength;
          const source = responseStream;
          async function* enforceMaxContentLength() {
            let totalResponseBytes = 0;
            for await (const chunk of source) {
              totalResponseBytes += chunk.length;
              if (totalResponseBytes > limit) {
                throw new AxiosError_default(
                  "maxContentLength size of " + limit + " exceeded",
                  AxiosError_default.ERR_BAD_RESPONSE,
                  config,
                  lastRequest
                );
              }
              yield chunk;
            }
          }
          responseStream = stream3.Readable.from(enforceMaxContentLength(), {
            objectMode: false
          });
        }
        response.data = responseStream;
        settle(resolve, reject, response);
      } else {
        const responseBuffer = [];
        let totalResponseBytes = 0;
        responseStream.on("data", function handleStreamData(chunk) {
          responseBuffer.push(chunk);
          totalResponseBytes += chunk.length;
          if (maxContentLength > -1 && totalResponseBytes > maxContentLength) {
            rejected = true;
            responseStream.destroy();
            abort(
              new AxiosError_default(
                "maxContentLength size of " + maxContentLength + " exceeded",
                AxiosError_default.ERR_BAD_RESPONSE,
                config,
                lastRequest
              )
            );
          }
        });
        responseStream.on("aborted", function handlerStreamAborted() {
          if (rejected) {
            return;
          }
          const err = new AxiosError_default(
            "stream has been aborted",
            AxiosError_default.ERR_BAD_RESPONSE,
            config,
            lastRequest,
            response
          );
          responseStream.destroy(err);
          reject(err);
        });
        responseStream.on("error", function handleStreamError(err) {
          if (rejected) return;
          reject(AxiosError_default.from(err, null, config, lastRequest, response));
        });
        responseStream.on("end", function handleStreamEnd() {
          try {
            let responseData = responseBuffer.length === 1 ? responseBuffer[0] : Buffer.concat(responseBuffer);
            if (responseType !== "arraybuffer") {
              responseData = responseData.toString(responseEncoding);
              if (!responseEncoding || responseEncoding === "utf8") {
                responseData = utils_default.stripBOM(responseData);
              }
            }
            response.data = responseData;
          } catch (err) {
            return reject(AxiosError_default.from(err, null, config, response.request, response));
          }
          settle(resolve, reject, response);
        });
      }
      abortEmitter.once("abort", (err) => {
        if (!responseStream.destroyed) {
          responseStream.emit("error", err);
          responseStream.destroy();
        }
      });
    });
    abortEmitter.once("abort", (err) => {
      if (req.close) {
        req.close();
      } else {
        req.destroy(err);
      }
    });
    req.on("error", function handleRequestError(err) {
      reject(AxiosError_default.from(err, null, config, req));
    });
    const boundSockets = /* @__PURE__ */ new Set();
    req.on("socket", function handleRequestSocket(socket) {
      if (typeof socket.setKeepAlive === "function") {
        socket.setKeepAlive(true, 1e3 * 60);
      }
      if (!socket[kAxiosSocketListener]) {
        socket.on("error", handleSocketError);
        socket[kAxiosSocketListener] = true;
      }
      socket[kAxiosCurrentReq] = req;
      boundSockets.add(socket);
    });
    req.once("close", function clearCurrentReq() {
      clearConnectPhaseTimer();
      for (const socket of boundSockets) {
        if (socket[kAxiosCurrentReq] === req) {
          socket[kAxiosCurrentReq] = null;
        }
      }
      boundSockets.clear();
    });
    if (own2("timeout")) {
      const timeout = parseInt(own2("timeout"), 10);
      if (Number.isNaN(timeout)) {
        abort(
          new AxiosError_default(
            "error trying to parse `config.timeout` to int",
            AxiosError_default.ERR_BAD_OPTION_VALUE,
            config,
            req
          )
        );
        return;
      }
      const handleTimeout = function handleTimeout2() {
        if (isDone) return;
        abort(createTimeoutError());
      };
      if (isNativeTransport && timeout > 0) {
        connectPhaseTimer = setTimeout(handleTimeout, timeout);
      }
      req.setTimeout(timeout, handleTimeout);
    } else {
      req.setTimeout(0);
    }
    if (utils_default.isStream(data)) {
      let ended = false;
      let errored = false;
      data.on("end", () => {
        ended = true;
      });
      data.once("error", (err) => {
        errored = true;
        req.destroy(err);
      });
      data.on("close", () => {
        if (!ended && !errored) {
          abort(new CanceledError_default("Request stream has been aborted", config, req));
        }
      });
      let uploadStream = data;
      if (maxBodyLength > -1 && !transportEnforcesMaxBodyLength) {
        const limit = maxBodyLength;
        let bytesSent = 0;
        uploadStream = stream3.pipeline(
          [
            data,
            new stream3.Transform({
              transform(chunk, _enc, cb) {
                bytesSent += chunk.length;
                if (bytesSent > limit) {
                  return cb(
                    new AxiosError_default(
                      "Request body larger than maxBodyLength limit",
                      AxiosError_default.ERR_BAD_REQUEST,
                      config,
                      req
                    )
                  );
                }
                cb(null, chunk);
              }
            })
          ],
          utils_default.noop
        );
        uploadStream.on("error", (err) => {
          if (!req.destroyed) req.destroy(err);
        });
      }
      uploadStream.pipe(req);
    } else {
      data && req.write(data);
      req.end();
    }
  });
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/isURLSameOrigin.js
var isURLSameOrigin_default = platform_default.hasStandardBrowserEnv ? /* @__PURE__ */ ((origin2, isMSIE) => (url2) => {
  url2 = new URL(url2, platform_default.origin);
  return origin2.protocol === url2.protocol && origin2.host === url2.host && (isMSIE || origin2.port === url2.port);
})(
  new URL(platform_default.origin),
  platform_default.navigator && /(msie|trident)/i.test(platform_default.navigator.userAgent)
) : () => true;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/cookies.js
var cookies_default = platform_default.hasStandardBrowserEnv ? (
  // Standard browser envs support document.cookie
  {
    write(name, value, expires, path, domain, secure, sameSite) {
      if (typeof document === "undefined") return;
      const cookie = [`${name}=${encodeURIComponent(value)}`];
      if (utils_default.isNumber(expires)) {
        cookie.push(`expires=${new Date(expires).toUTCString()}`);
      }
      if (utils_default.isString(path)) {
        cookie.push(`path=${path}`);
      }
      if (utils_default.isString(domain)) {
        cookie.push(`domain=${domain}`);
      }
      if (secure === true) {
        cookie.push("secure");
      }
      if (utils_default.isString(sameSite)) {
        cookie.push(`SameSite=${sameSite}`);
      }
      document.cookie = cookie.join("; ");
    },
    read(name) {
      if (typeof document === "undefined") return null;
      const cookies = document.cookie.split(";");
      for (let i = 0; i < cookies.length; i++) {
        const cookie = cookies[i].replace(/^\s+/, "");
        const eq = cookie.indexOf("=");
        if (eq !== -1 && cookie.slice(0, eq) === name) {
          try {
            return decodeURIComponent(cookie.slice(eq + 1));
          } catch (e) {
            return cookie.slice(eq + 1);
          }
        }
      }
      return null;
    },
    remove(name) {
      this.write(name, "", Date.now() - 864e5, "/");
    }
  }
) : (
  // Non-standard browser env (web workers, react-native) lack needed support.
  {
    write() {
    },
    read() {
      return null;
    },
    remove() {
    }
  }
);

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/mergeConfig.js
var headersToObject = (thing) => thing instanceof AxiosHeaders_default ? { ...thing } : thing;
var ownEnumerableKeys = (thing) => {
  if (Object.getOwnPropertySymbols && Object.getOwnPropertyDescriptor) {
    return Object.keys(thing).concat(
      Object.getOwnPropertySymbols(thing).filter(
        (symbol) => Object.getOwnPropertyDescriptor(thing, symbol).enumerable
      )
    );
  }
  return Object.keys(thing);
};
function mergeConfig(config1, config2) {
  config1 = config1 || {};
  config2 = config2 || {};
  const config = /* @__PURE__ */ Object.create(null);
  Object.defineProperty(config, "hasOwnProperty", {
    // Null-proto descriptor so a polluted Object.prototype.get cannot turn
    // this data descriptor into an accessor descriptor on the way in.
    __proto__: null,
    value: Object.prototype.hasOwnProperty,
    enumerable: false,
    writable: true,
    configurable: true
  });
  function getMergedValue(target, source, prop, caseless) {
    if (utils_default.isPlainObject(target) && utils_default.isPlainObject(source)) {
      return utils_default.merge.call({ caseless }, target, source);
    } else if (utils_default.isPlainObject(source)) {
      return utils_default.merge({}, source);
    } else if (utils_default.isArray(source)) {
      return source.slice();
    }
    return source;
  }
  function mergeDeepProperties(a, b, prop, caseless) {
    if (!utils_default.isUndefined(b)) {
      return getMergedValue(a, b, prop, caseless);
    } else if (!utils_default.isUndefined(a)) {
      return getMergedValue(void 0, a, prop, caseless);
    }
  }
  function valueFromConfig2(a, b) {
    if (!utils_default.isUndefined(b)) {
      return getMergedValue(void 0, b);
    }
  }
  function defaultToConfig2(a, b) {
    if (!utils_default.isUndefined(b)) {
      return getMergedValue(void 0, b);
    } else if (!utils_default.isUndefined(a)) {
      return getMergedValue(void 0, a);
    }
  }
  function getMergedTransitionalOption(prop) {
    const transitional2 = utils_default.hasOwnProp(config2, "transitional") ? config2.transitional : void 0;
    if (!utils_default.isUndefined(transitional2)) {
      if (utils_default.isPlainObject(transitional2)) {
        if (utils_default.hasOwnProp(transitional2, prop)) {
          return transitional2[prop];
        }
      } else {
        return void 0;
      }
    }
    const transitional1 = utils_default.hasOwnProp(config1, "transitional") ? config1.transitional : void 0;
    if (utils_default.isPlainObject(transitional1) && utils_default.hasOwnProp(transitional1, prop)) {
      return transitional1[prop];
    }
    return void 0;
  }
  function mergeDirectKeys(a, b, prop) {
    if (utils_default.hasOwnProp(config2, prop)) {
      return getMergedValue(a, b);
    } else if (utils_default.hasOwnProp(config1, prop)) {
      return getMergedValue(void 0, a);
    }
  }
  const mergeMap = {
    url: valueFromConfig2,
    method: valueFromConfig2,
    data: valueFromConfig2,
    baseURL: defaultToConfig2,
    transformRequest: defaultToConfig2,
    transformResponse: defaultToConfig2,
    paramsSerializer: defaultToConfig2,
    timeout: defaultToConfig2,
    timeoutErrorMessage: defaultToConfig2,
    withCredentials: defaultToConfig2,
    withXSRFToken: defaultToConfig2,
    adapter: defaultToConfig2,
    responseType: defaultToConfig2,
    xsrfCookieName: defaultToConfig2,
    xsrfHeaderName: defaultToConfig2,
    onUploadProgress: defaultToConfig2,
    onDownloadProgress: defaultToConfig2,
    decompress: defaultToConfig2,
    maxContentLength: defaultToConfig2,
    maxBodyLength: defaultToConfig2,
    beforeRedirect: defaultToConfig2,
    transport: defaultToConfig2,
    httpAgent: defaultToConfig2,
    httpsAgent: defaultToConfig2,
    cancelToken: defaultToConfig2,
    socketPath: defaultToConfig2,
    allowedSocketPaths: defaultToConfig2,
    responseEncoding: defaultToConfig2,
    validateStatus: mergeDirectKeys,
    headers: (a, b, prop) => mergeDeepProperties(headersToObject(a), headersToObject(b), prop, true)
  };
  utils_default.forEach(ownEnumerableKeys({ ...config1, ...config2 }), function computeConfigValue(prop) {
    if (prop === "__proto__" || prop === "constructor" || prop === "prototype") return;
    const merge2 = utils_default.hasOwnProp(mergeMap, prop) ? mergeMap[prop] : mergeDeepProperties;
    const a = utils_default.hasOwnProp(config1, prop) ? config1[prop] : void 0;
    const b = utils_default.hasOwnProp(config2, prop) ? config2[prop] : void 0;
    const configValue = merge2(a, b, prop);
    utils_default.isUndefined(configValue) && merge2 !== mergeDirectKeys || (config[prop] = configValue);
  });
  if (utils_default.hasOwnProp(config2, "validateStatus") && utils_default.isUndefined(config2.validateStatus) && getMergedTransitionalOption("validateStatusUndefinedResolves") === false) {
    if (utils_default.hasOwnProp(config1, "validateStatus")) {
      config.validateStatus = getMergedValue(void 0, config1.validateStatus);
    } else {
      delete config.validateStatus;
    }
  }
  return config;
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/resolveConfig.js
var encodeUTF8 = (str) => encodeURIComponent(str).replace(
  /%([0-9A-F]{2})/gi,
  (_, hex) => String.fromCharCode(parseInt(hex, 16))
);
function resolveConfig(config) {
  const newConfig = mergeConfig({}, config);
  const own2 = (key) => utils_default.hasOwnProp(newConfig, key) ? newConfig[key] : void 0;
  const data = own2("data");
  let withXSRFToken = own2("withXSRFToken");
  const xsrfHeaderName = own2("xsrfHeaderName");
  const xsrfCookieName = own2("xsrfCookieName");
  let headers = own2("headers");
  const auth = own2("auth");
  const baseURL = own2("baseURL");
  const allowAbsoluteUrls = own2("allowAbsoluteUrls");
  const url2 = own2("url");
  newConfig.headers = headers = AxiosHeaders_default.from(headers);
  newConfig.url = buildURL(
    buildFullPath(baseURL, url2, allowAbsoluteUrls, newConfig),
    own2("params"),
    own2("paramsSerializer")
  );
  if (auth) {
    const username = utils_default.getSafeProp(auth, "username") || "";
    const password = utils_default.getSafeProp(auth, "password") || "";
    try {
      headers.set(
        "Authorization",
        "Basic " + btoa(username + ":" + (password ? encodeUTF8(password) : ""))
      );
    } catch (e) {
      throw AxiosError_default.from(e, AxiosError_default.ERR_BAD_OPTION_VALUE, config);
    }
  }
  if (utils_default.isFormData(data)) {
    const getHeaders = utils_default.getSafeProp(data, "getHeaders");
    if (platform_default.hasStandardBrowserEnv || platform_default.hasStandardBrowserWebWorkerEnv || utils_default.isReactNative(data)) {
      headers.setContentType(void 0);
    } else if (utils_default.isFunction(getHeaders)) {
      setFormDataHeaders(headers, getHeaders.call(data), own2("formDataHeaderPolicy"));
    }
  }
  if (platform_default.hasStandardBrowserEnv) {
    if (utils_default.isFunction(withXSRFToken)) {
      withXSRFToken = withXSRFToken(newConfig);
    }
    const shouldSendXSRF = withXSRFToken === true || withXSRFToken == null && isURLSameOrigin_default(newConfig.url);
    if (shouldSendXSRF) {
      const xsrfValue = xsrfHeaderName && xsrfCookieName && cookies_default.read(xsrfCookieName);
      if (xsrfValue) {
        headers.set(xsrfHeaderName, xsrfValue);
      }
    }
  }
  return newConfig;
}
var resolveConfig_default = resolveConfig;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/xhr.js
var isXHRAdapterSupported = typeof XMLHttpRequest !== "undefined";
var xhr_default = isXHRAdapterSupported && function(config) {
  return new Promise(function dispatchXhrRequest(resolve, reject) {
    const _config = resolveConfig_default(config);
    let requestData = _config.data;
    const requestHeaders = AxiosHeaders_default.from(_config.headers).normalize();
    let { responseType, onUploadProgress, onDownloadProgress } = _config;
    let onCanceled;
    let uploadThrottled, downloadThrottled;
    let flushUpload, flushDownload, flushDownloadWithEvent;
    function done() {
      flushUpload && flushUpload();
      flushDownload && flushDownload();
      _config.cancelToken && _config.cancelToken.unsubscribe(onCanceled);
      _config.signal && _config.signal.removeEventListener("abort", onCanceled);
    }
    let request = new XMLHttpRequest();
    request.open(_config.method.toUpperCase(), _config.url, true);
    request.timeout = _config.timeout;
    function onloadend(event) {
      if (!request) {
        return;
      }
      if (request.status === 0 && (parseProtocol(normalizeURLForProtocolCheck(_config.url)) || parseProtocol(platform_default.origin)) !== "file" && !(request.responseURL && request.responseURL.startsWith("file:"))) {
        reject(new AxiosError_default("Request aborted", AxiosError_default.ECONNABORTED, config, request));
        done();
        request = null;
        return;
      }
      try {
        if (event) {
          flushDownloadWithEvent && flushDownloadWithEvent(event);
        } else {
          flushDownload && flushDownload();
        }
      } catch (err) {
        setTimeout(() => {
          throw err;
        });
      }
      if (!request) {
        return;
      }
      const responseHeaders = AxiosHeaders_default.from(
        "getAllResponseHeaders" in request && request.getAllResponseHeaders()
      );
      const responseData = !responseType || responseType === "text" || responseType === "json" ? request.responseText : request.response;
      const response = {
        data: responseData,
        status: request.status,
        statusText: request.statusText,
        headers: responseHeaders,
        config,
        request
      };
      settle(
        function _resolve(value) {
          resolve(value);
          done();
        },
        function _reject(err) {
          reject(err);
          done();
        },
        response
      );
      request = null;
    }
    if ("onloadend" in request) {
      request.onloadend = onloadend;
    } else {
      request.onreadystatechange = function handleLoad() {
        if (!request || request.readyState !== 4) {
          return;
        }
        if (request.status === 0 && !(request.responseURL && request.responseURL.startsWith("file:"))) {
          return;
        }
        setTimeout(onloadend);
      };
    }
    request.onabort = function handleAbort() {
      if (!request) {
        return;
      }
      reject(new AxiosError_default("Request aborted", AxiosError_default.ECONNABORTED, config, request));
      done();
      request = null;
    };
    request.onerror = function handleError(event) {
      const msg = event && event.message ? event.message : "Network Error";
      const err = new AxiosError_default(msg, AxiosError_default.ERR_NETWORK, config, request);
      err.event = event || null;
      reject(err);
      done();
      request = null;
    };
    request.ontimeout = function handleTimeout() {
      let timeoutErrorMessage = _config.timeout ? "timeout of " + _config.timeout + "ms exceeded" : "timeout exceeded";
      const transitional2 = _config.transitional || transitional_default;
      if (_config.timeoutErrorMessage) {
        timeoutErrorMessage = _config.timeoutErrorMessage;
      }
      reject(
        new AxiosError_default(
          timeoutErrorMessage,
          transitional2.clarifyTimeoutError ? AxiosError_default.ETIMEDOUT : AxiosError_default.ECONNABORTED,
          config,
          request
        )
      );
      done();
      request = null;
    };
    requestData === void 0 && requestHeaders.setContentType(null);
    if ("setRequestHeader" in request) {
      utils_default.forEach(toByteStringHeaderObject(requestHeaders), function setRequestHeader(val, key) {
        request.setRequestHeader(key, val);
      });
    }
    if (!utils_default.isUndefined(_config.withCredentials)) {
      request.withCredentials = !!_config.withCredentials;
    }
    if (responseType && responseType !== "json") {
      request.responseType = _config.responseType;
    }
    if (onDownloadProgress) {
      [downloadThrottled, flushDownload, flushDownloadWithEvent] = progressEventReducer(
        onDownloadProgress,
        true
      );
      request.addEventListener("progress", downloadThrottled);
    }
    if (onUploadProgress && request.upload) {
      [uploadThrottled, flushUpload] = progressEventReducer(onUploadProgress);
      request.upload.addEventListener("progress", uploadThrottled);
      request.upload.addEventListener("loadend", flushUpload);
    }
    if (_config.cancelToken || _config.signal) {
      onCanceled = (cancel) => {
        if (!request) {
          return;
        }
        reject(!cancel || cancel.type ? new CanceledError_default(null, config, request) : cancel);
        request.abort();
        done();
        request = null;
      };
      _config.cancelToken && _config.cancelToken.subscribe(onCanceled);
      if (_config.signal) {
        _config.signal.aborted ? onCanceled() : _config.signal.addEventListener("abort", onCanceled);
      }
    }
    const protocol = parseProtocol(_config.url);
    if (protocol && !platform_default.protocols.includes(protocol)) {
      reject(
        new AxiosError_default(
          "Unsupported protocol " + protocol + ":",
          AxiosError_default.ERR_BAD_REQUEST,
          config
        )
      );
      done();
      return;
    }
    request.send(requestData || null);
  });
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/composeSignals.js
var composeSignals = (signals, timeout) => {
  signals = signals ? signals.filter(Boolean) : [];
  if (!timeout && !signals.length) {
    return;
  }
  const controller = new AbortController();
  let aborted = false;
  const onabort = function(reason) {
    if (!aborted) {
      aborted = true;
      unsubscribe();
      const err = reason instanceof Error ? reason : this.reason;
      controller.abort(
        err instanceof AxiosError_default ? err : new CanceledError_default(err instanceof Error ? err.message : err)
      );
    }
  };
  let timer = timeout && setTimeout(() => {
    timer = null;
    onabort(new AxiosError_default(`timeout of ${timeout}ms exceeded`, AxiosError_default.ETIMEDOUT));
  }, timeout);
  const unsubscribe = () => {
    if (!signals) {
      return;
    }
    timer && clearTimeout(timer);
    timer = null;
    signals.forEach((signal2) => {
      signal2.unsubscribe ? signal2.unsubscribe(onabort) : signal2.removeEventListener("abort", onabort);
    });
    signals = null;
  };
  signals.forEach((signal2) => {
    if (aborted) {
      return;
    }
    if (signal2.aborted) {
      onabort.call(signal2);
      return;
    }
    signal2.addEventListener("abort", onabort, { once: true });
  });
  const { signal } = controller;
  signal.unsubscribe = () => utils_default.asap(unsubscribe);
  return signal;
};
var composeSignals_default = composeSignals;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/trackStream.js
var streamChunk = function* (chunk, chunkSize) {
  let len = chunk.byteLength;
  if (!chunkSize || len < chunkSize) {
    yield chunk;
    return;
  }
  let pos = 0;
  let end;
  while (pos < len) {
    end = pos + chunkSize;
    yield chunk.slice(pos, end);
    pos = end;
  }
};
var readBytes = async function* (iterable, chunkSize) {
  for await (const chunk of readStream(iterable)) {
    yield* streamChunk(chunk, chunkSize);
  }
};
var readStream = async function* (stream4) {
  if (stream4[Symbol.asyncIterator]) {
    yield* stream4;
    return;
  }
  const reader = stream4.getReader();
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      yield value;
    }
  } finally {
    await reader.cancel();
  }
};
var trackStream = (stream4, chunkSize, onProgress, onFinish) => {
  const iterator2 = readBytes(stream4, chunkSize);
  let bytes = 0;
  let done;
  let _onFinish = (e) => {
    if (!done) {
      done = true;
      onFinish && onFinish(e);
    }
  };
  return new ReadableStream(
    {
      async pull(controller) {
        try {
          const { done: done2, value } = await iterator2.next();
          if (done2) {
            _onFinish();
            controller.close();
            return;
          }
          let len = value.byteLength;
          if (onProgress) {
            let loadedBytes = bytes += len;
            onProgress(loadedBytes);
          }
          controller.enqueue(new Uint8Array(value));
        } catch (err) {
          _onFinish(err);
          throw err;
        }
      },
      cancel(reason) {
        _onFinish(reason);
        return iterator2.return();
      }
    },
    {
      highWaterMark: 2
    }
  );
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/fetch.js
var DEFAULT_CHUNK_SIZE = 64 * 1024;
var DEFAULT_REQUEST_OPTIONS = {
  cache: "default",
  redirect: "follow",
  referrer: "about:client",
  referrerPolicy: "",
  mode: "cors",
  integrity: "",
  keepalive: false,
  priority: "auto",
  window: null
};
var { isFunction: isFunction2 } = utils_default;
var encodeUTF82 = (str) => encodeURIComponent(str).replace(
  /%([0-9A-F]{2})/gi,
  (_, hex) => String.fromCharCode(parseInt(hex, 16))
);
var decodeURIComponentSafe2 = (value) => {
  if (!utils_default.isString(value)) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch (error) {
    return value;
  }
};
var test = (fn, ...args) => {
  try {
    return !!fn(...args);
  } catch (e) {
    return false;
  }
};
var maybeWithAuthCredentials = (url2) => {
  const protocolIndex = url2.indexOf("://");
  let urlToCheck = url2;
  if (protocolIndex !== -1) {
    urlToCheck = urlToCheck.slice(protocolIndex + 3);
  }
  return urlToCheck.includes("@") || urlToCheck.includes(":");
};
var factory = (env) => {
  const globalObject = utils_default.global !== void 0 && utils_default.global !== null ? utils_default.global : globalThis;
  const { ReadableStream: ReadableStream2, TextEncoder: TextEncoder2 } = globalObject;
  env = utils_default.merge.call(
    {
      skipUndefined: true
    },
    {
      Request: globalObject.Request,
      Response: globalObject.Response
    },
    env
  );
  const { fetch: envFetch, Request, Response } = env;
  const isFetchSupported = envFetch ? isFunction2(envFetch) : typeof fetch === "function";
  const isRequestSupported = isFunction2(Request);
  const isResponseSupported = isFunction2(Response);
  if (!isFetchSupported) {
    return false;
  }
  const isReadableStreamSupported = isFetchSupported && isFunction2(ReadableStream2);
  const encodeText = isFetchSupported && (typeof TextEncoder2 === "function" ? /* @__PURE__ */ ((encoder) => (str) => encoder.encode(str))(new TextEncoder2()) : async (str) => new Uint8Array(await new Request(str).arrayBuffer()));
  const supportsRequestStream = isRequestSupported && isReadableStreamSupported && test(() => {
    let duplexAccessed = false;
    const request = new Request(platform_default.origin, {
      body: new ReadableStream2(),
      method: "POST",
      get duplex() {
        duplexAccessed = true;
        return "half";
      }
    });
    const hasContentType = request.headers.has("Content-Type");
    if (request.body != null) {
      request.body.cancel();
    }
    return duplexAccessed && !hasContentType;
  });
  const supportsResponseStream = isResponseSupported && isReadableStreamSupported && test(() => utils_default.isReadableStream(new Response("").body));
  const resolvers = {
    stream: supportsResponseStream && ((res) => res.body)
  };
  isFetchSupported && (() => {
    ["text", "arrayBuffer", "blob", "formData", "stream"].forEach((type) => {
      !resolvers[type] && (resolvers[type] = (res, config) => {
        let method = res && res[type];
        if (method) {
          return method.call(res);
        }
        throw new AxiosError_default(
          `Response type '${type}' is not supported`,
          AxiosError_default.ERR_NOT_SUPPORT,
          config
        );
      });
    });
  })();
  const getBodyLength = async (body) => {
    if (body == null) {
      return 0;
    }
    if (utils_default.isBlob(body)) {
      return body.size;
    }
    if (utils_default.isSpecCompliantForm(body)) {
      const _request = new Request(platform_default.origin, {
        method: "POST",
        body
      });
      return (await _request.arrayBuffer()).byteLength;
    }
    if (utils_default.isArrayBufferView(body) || utils_default.isArrayBuffer(body)) {
      return body.byteLength;
    }
    if (utils_default.isURLSearchParams(body)) {
      body = body + "";
    }
    if (utils_default.isString(body)) {
      return (await encodeText(body)).byteLength;
    }
  };
  const resolveBodyLength = async (headers, body) => {
    const length = utils_default.toFiniteNumber(headers.getContentLength());
    return length == null ? getBodyLength(body) : length;
  };
  return async (config) => {
    let {
      url: url2,
      method,
      data,
      signal,
      cancelToken,
      timeout,
      onDownloadProgress,
      onUploadProgress,
      responseType,
      headers,
      withCredentials = "same-origin",
      fetchOptions,
      maxContentLength,
      maxBodyLength,
      maxRedirects
    } = resolveConfig_default(config);
    const hasMaxContentLength = utils_default.isNumber(maxContentLength) && maxContentLength > -1;
    const hasMaxBodyLength = utils_default.isNumber(maxBodyLength) && maxBodyLength > -1;
    const own2 = (key) => utils_default.hasOwnProp(config, key) ? config[key] : void 0;
    let _fetch = envFetch || fetch;
    responseType = responseType ? (responseType + "").toLowerCase() : "text";
    let composedSignal = composeSignals_default(
      [signal, cancelToken && cancelToken.toAbortSignal()],
      timeout
    );
    let request = null;
    const unsubscribe = composedSignal && composedSignal.unsubscribe && (() => {
      composedSignal.unsubscribe();
    });
    let requestContentLength;
    let pendingBodyError = null;
    const maxBodyLengthError = () => new AxiosError_default(
      "Request body larger than maxBodyLength limit",
      AxiosError_default.ERR_BAD_REQUEST,
      config,
      request
    );
    try {
      let auth = void 0;
      const configAuth = own2("auth");
      if (configAuth) {
        const username = utils_default.getSafeProp(configAuth, "username") || "";
        const password = utils_default.getSafeProp(configAuth, "password") || "";
        auth = {
          username,
          password
        };
      }
      if (maybeWithAuthCredentials(url2)) {
        const parsedURL = new URL(url2, platform_default.origin);
        if (!auth && (parsedURL.username || parsedURL.password)) {
          const urlUsername = decodeURIComponentSafe2(parsedURL.username);
          const urlPassword = decodeURIComponentSafe2(parsedURL.password);
          auth = {
            username: urlUsername,
            password: urlPassword
          };
        }
        if (parsedURL.username || parsedURL.password) {
          parsedURL.username = "";
          parsedURL.password = "";
          url2 = parsedURL.href;
        }
      }
      if (auth) {
        headers.delete("authorization");
        headers.set(
          "Authorization",
          "Basic " + btoa(encodeUTF82((auth.username || "") + ":" + (auth.password || "")))
        );
      }
      if (hasMaxContentLength && typeof url2 === "string" && url2.startsWith("data:")) {
        const estimated = estimateDataURLDecodedBytes(url2);
        if (estimated > maxContentLength) {
          throw new AxiosError_default(
            "maxContentLength size of " + maxContentLength + " exceeded",
            AxiosError_default.ERR_BAD_RESPONSE,
            config,
            request
          );
        }
      }
      if (hasMaxBodyLength && method !== "get" && method !== "head") {
        const outboundLength = await getBodyLength(data);
        if (typeof outboundLength === "number" && isFinite(outboundLength)) {
          requestContentLength = outboundLength;
          if (outboundLength > maxBodyLength) {
            throw maxBodyLengthError();
          }
        }
      }
      const mustEnforceStreamBody = hasMaxBodyLength && (utils_default.isReadableStream(data) || utils_default.isStream(data));
      const trackRequestStream = (stream4, onProgress, flush) => trackStream(
        stream4,
        DEFAULT_CHUNK_SIZE,
        (loadedBytes) => {
          if (hasMaxBodyLength && loadedBytes > maxBodyLength) {
            throw pendingBodyError = maxBodyLengthError();
          }
          onProgress && onProgress(loadedBytes);
        },
        flush
      );
      if (supportsRequestStream && method !== "get" && method !== "head" && (onUploadProgress || mustEnforceStreamBody)) {
        requestContentLength = requestContentLength == null ? await resolveBodyLength(headers, data) : requestContentLength;
        if (requestContentLength !== 0 || mustEnforceStreamBody) {
          let _request = new Request(url2, {
            method: "POST",
            body: data,
            duplex: "half"
          });
          let contentTypeHeader;
          if (utils_default.isFormData(data) && (contentTypeHeader = _request.headers.get("content-type"))) {
            headers.setContentType(contentTypeHeader);
          }
          if (_request.body) {
            const [onProgress, flush] = onUploadProgress && progressEventDecorator(
              requestContentLength,
              progressEventReducer(asyncDecorator(onUploadProgress))
            ) || [];
            data = trackRequestStream(_request.body, onProgress, flush);
          }
        }
      } else if (mustEnforceStreamBody && !isRequestSupported && isReadableStreamSupported && method !== "get" && method !== "head") {
        data = trackRequestStream(data);
      } else if (mustEnforceStreamBody && isRequestSupported && !supportsRequestStream && method !== "get" && method !== "head") {
        throw new AxiosError_default(
          "Stream request bodies are not supported by the current fetch implementation",
          AxiosError_default.ERR_NOT_SUPPORT,
          config,
          request
        );
      }
      if (!utils_default.isString(withCredentials)) {
        withCredentials = withCredentials ? "include" : "omit";
      }
      const isCredentialsSupported = isRequestSupported && "credentials" in Request.prototype;
      if (utils_default.isFormData(data)) {
        const contentType = headers.getContentType();
        if (contentType && /^multipart\/form-data/i.test(contentType) && !/boundary=/i.test(contentType)) {
          headers.delete("content-type");
        }
      }
      headers.set("User-Agent", "axios/" + VERSION, false);
      const safeFetchOptions = fetchOptions == null ? fetchOptions : Object.assign(/* @__PURE__ */ Object.create(null), fetchOptions);
      if (safeFetchOptions) {
        delete safeFetchOptions.body;
        delete safeFetchOptions.headers;
        delete safeFetchOptions.method;
        delete safeFetchOptions.signal;
        delete safeFetchOptions.duplex;
        delete safeFetchOptions.credentials;
      }
      const resolvedOptions = Object.assign(/* @__PURE__ */ Object.create(null), safeFetchOptions, {
        signal: composedSignal,
        method: method.toUpperCase(),
        headers: toByteStringHeaderObject(headers.normalize()),
        body: data,
        duplex: "half",
        credentials: isCredentialsSupported ? withCredentials : void 0
      });
      if (isRequestSupported) {
        utils_default.forEach(DEFAULT_REQUEST_OPTIONS, (value, key) => {
          if (resolvedOptions[key] === void 0) {
            resolvedOptions[key] = value;
          }
        });
        if (resolvedOptions.signal === void 0) {
          resolvedOptions.signal = null;
        }
        if (resolvedOptions.body === void 0) {
          resolvedOptions.body = null;
        }
      }
      if (maxRedirects === 0) {
        resolvedOptions.redirect = "manual";
        if (safeFetchOptions) {
          safeFetchOptions.redirect = "manual";
        }
      }
      request = isRequestSupported && new Request(url2, resolvedOptions);
      let response = await (isRequestSupported ? _fetch(request, safeFetchOptions) : _fetch(url2, resolvedOptions));
      const responseHeaders = AxiosHeaders_default.from(response.headers);
      if (hasMaxContentLength) {
        const declaredLength = utils_default.toFiniteNumber(responseHeaders.getContentLength());
        if (declaredLength != null && declaredLength > maxContentLength) {
          throw new AxiosError_default(
            "maxContentLength size of " + maxContentLength + " exceeded",
            AxiosError_default.ERR_BAD_RESPONSE,
            config,
            request
          );
        }
      }
      const isStreamResponse = supportsResponseStream && (responseType === "stream" || responseType === "response");
      if (supportsResponseStream && response.body && (onDownloadProgress || hasMaxContentLength || isStreamResponse && unsubscribe)) {
        const options = {};
        ["status", "statusText", "headers"].forEach((prop) => {
          options[prop] = response[prop];
        });
        const responseContentLength = utils_default.toFiniteNumber(responseHeaders.getContentLength());
        const [onProgress, flush] = onDownloadProgress && progressEventDecorator(
          responseContentLength,
          progressEventReducer(asyncDecorator(onDownloadProgress), true)
        ) || [];
        let bytesRead = 0;
        const onChunkProgress = (loadedBytes) => {
          if (hasMaxContentLength) {
            bytesRead = loadedBytes;
            if (bytesRead > maxContentLength) {
              throw new AxiosError_default(
                "maxContentLength size of " + maxContentLength + " exceeded",
                AxiosError_default.ERR_BAD_RESPONSE,
                config,
                request
              );
            }
          }
          onProgress && onProgress(loadedBytes);
        };
        response = new Response(
          trackStream(response.body, DEFAULT_CHUNK_SIZE, onChunkProgress, () => {
            flush && flush();
            unsubscribe && unsubscribe();
          }),
          options
        );
      }
      responseType = responseType || "text";
      let responseData = await resolvers[utils_default.findKey(resolvers, responseType) || "text"](
        response,
        config
      );
      if (hasMaxContentLength && !supportsResponseStream && !isStreamResponse) {
        let materializedSize;
        if (responseData != null) {
          if (typeof responseData.byteLength === "number") {
            materializedSize = responseData.byteLength;
          } else if (typeof responseData.size === "number") {
            materializedSize = responseData.size;
          } else if (typeof responseData === "string") {
            materializedSize = typeof TextEncoder2 === "function" ? new TextEncoder2().encode(responseData).byteLength : responseData.length;
          }
        }
        if (typeof materializedSize === "number" && materializedSize > maxContentLength) {
          throw new AxiosError_default(
            "maxContentLength size of " + maxContentLength + " exceeded",
            AxiosError_default.ERR_BAD_RESPONSE,
            config,
            request
          );
        }
      }
      !isStreamResponse && unsubscribe && unsubscribe();
      return await new Promise((resolve, reject) => {
        settle(resolve, reject, {
          data: responseData,
          headers: AxiosHeaders_default.from(response.headers),
          status: response.status,
          statusText: response.statusText,
          config,
          request
        });
      });
    } catch (err) {
      unsubscribe && unsubscribe();
      if (composedSignal && composedSignal.aborted && composedSignal.reason instanceof AxiosError_default) {
        const canceledError = composedSignal.reason;
        canceledError.config = config;
        request && (canceledError.request = request);
        if (err !== canceledError) {
          Object.defineProperty(canceledError, "cause", {
            __proto__: null,
            value: err,
            writable: true,
            enumerable: false,
            configurable: true
          });
        }
        throw canceledError;
      }
      if (pendingBodyError) {
        request && !pendingBodyError.request && (pendingBodyError.request = request);
        throw pendingBodyError;
      }
      if (err instanceof AxiosError_default) {
        request && !err.request && (err.request = request);
        throw err;
      }
      if (err && err.name === "TypeError" && /Load failed|fetch/i.test(err.message)) {
        const networkError = new AxiosError_default(
          "Network Error",
          AxiosError_default.ERR_NETWORK,
          config,
          request,
          err && err.response
        );
        Object.defineProperty(networkError, "cause", {
          __proto__: null,
          value: err.cause || err,
          writable: true,
          enumerable: false,
          configurable: true
        });
        throw networkError;
      }
      throw AxiosError_default.from(err, err && err.code, config, request, err && err.response);
    }
  };
};
var seedCache = /* @__PURE__ */ new Map();
var getFetch = (config) => {
  let env = config && config.env || {};
  const { fetch: fetch2, Request, Response } = env;
  const seeds = [Request, Response, fetch2];
  let len = seeds.length, i = len, seed, target, map = seedCache;
  while (i--) {
    seed = seeds[i];
    target = map.get(seed);
    target === void 0 && map.set(seed, target = i ? /* @__PURE__ */ new Map() : factory(env));
    map = target;
  }
  return target;
};
var adapter = getFetch();

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/adapters/adapters.js
var knownAdapters = {
  http: http_default,
  xhr: xhr_default,
  fetch: {
    get: getFetch
  }
};
utils_default.forEach(knownAdapters, (fn, value) => {
  if (fn) {
    try {
      Object.defineProperty(fn, "name", { __proto__: null, value });
    } catch (e) {
    }
    Object.defineProperty(fn, "adapterName", { __proto__: null, value });
  }
});
var renderReason = (reason) => `- ${reason}`;
var isResolvedHandle = (adapter2) => utils_default.isFunction(adapter2) || adapter2 === null || adapter2 === false;
function getAdapter(adapters, config) {
  adapters = utils_default.isArray(adapters) ? adapters : [adapters];
  const { length } = adapters;
  let nameOrAdapter;
  let adapter2;
  const rejectedReasons = {};
  for (let i = 0; i < length; i++) {
    nameOrAdapter = adapters[i];
    let id;
    adapter2 = nameOrAdapter;
    if (!isResolvedHandle(nameOrAdapter)) {
      adapter2 = knownAdapters[(id = String(nameOrAdapter)).toLowerCase()];
      if (adapter2 === void 0) {
        throw new AxiosError_default(`Unknown adapter '${id}'`);
      }
    }
    if (adapter2 && (utils_default.isFunction(adapter2) || (adapter2 = adapter2.get(config)))) {
      break;
    }
    rejectedReasons[id || "#" + i] = adapter2;
  }
  if (!adapter2) {
    const reasons = Object.entries(rejectedReasons).map(
      ([id, state2]) => `adapter ${id} ` + (state2 === false ? "is not supported by the environment" : "is not available in the build")
    );
    let s = length ? reasons.length > 1 ? "since :\n" + reasons.map(renderReason).join("\n") : " " + renderReason(reasons[0]) : "as no adapter specified";
    throw new AxiosError_default(
      `There is no suitable adapter to dispatch the request ` + s,
      AxiosError_default.ERR_NOT_SUPPORT
    );
  }
  return adapter2;
}
var adapters_default = {
  /**
   * Resolve an adapter from a list of adapter names or functions.
   * @type {Function}
   */
  getAdapter,
  /**
   * Exposes all known adapters
   * @type {Object<string, Function|Object>}
   */
  adapters: knownAdapters
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/dispatchRequest.js
function throwIfCancellationRequested(config) {
  if (config.cancelToken) {
    config.cancelToken.throwIfRequested();
  }
  if (config.signal && config.signal.aborted) {
    throw new CanceledError_default(null, config);
  }
}
function dispatchRequest(_config) {
  const config = utils_default.toSafeFlatObject(_config);
  throwIfCancellationRequested(config);
  config.headers = AxiosHeaders_default.from(utils_default.getSafeProp(config, "headers"));
  config.data = transformData.call(config, config.transformRequest);
  if (["post", "put", "patch"].indexOf(config.method) !== -1) {
    config.headers.setContentType("application/x-www-form-urlencoded", false);
  }
  const adapter2 = adapters_default.getAdapter(config.adapter || defaults_default.adapter, config);
  return adapter2(config).then(
    function onAdapterResolution(response) {
      throwIfCancellationRequested(config);
      config.response = response;
      try {
        response.data = transformData.call(config, config.transformResponse, response);
      } finally {
        delete config.response;
      }
      response.headers = AxiosHeaders_default.from(response.headers);
      return response;
    },
    function onAdapterRejection(reason) {
      if (!isCancel(reason)) {
        throwIfCancellationRequested(config);
        if (reason && reason.response) {
          config.response = reason.response;
          try {
            reason.response.data = transformData.call(
              config,
              config.transformResponse,
              reason.response
            );
          } finally {
            delete config.response;
          }
          reason.response.headers = AxiosHeaders_default.from(reason.response.headers);
        }
      }
      return Promise.reject(reason);
    }
  );
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/validator.js
var validators = {};
["object", "boolean", "number", "function", "string", "symbol"].forEach((type, i) => {
  validators[type] = function validator(thing) {
    return typeof thing === type || "a" + (i < 1 ? "n " : " ") + type;
  };
});
var deprecatedWarnings = {};
validators.transitional = function transitional(validator, version, message) {
  function formatMessage(opt, desc) {
    return "[Axios v" + VERSION + "] Transitional option '" + opt + "'" + desc + (message ? ". " + message : "");
  }
  return (value, opt, opts) => {
    if (validator === false) {
      throw new AxiosError_default(
        formatMessage(opt, " has been removed" + (version ? " in " + version : "")),
        AxiosError_default.ERR_DEPRECATED
      );
    }
    if (version && !deprecatedWarnings[opt]) {
      deprecatedWarnings[opt] = true;
      console.warn(
        formatMessage(
          opt,
          " has been deprecated since v" + version + " and will be removed in the near future"
        )
      );
    }
    return validator ? validator(value, opt, opts) : true;
  };
};
validators.spelling = function spelling(correctSpelling) {
  return (value, opt) => {
    console.warn(`${opt} is likely a misspelling of ${correctSpelling}`);
    return true;
  };
};
function assertOptions(options, schema, allowUnknown) {
  if (typeof options !== "object" || options === null) {
    throw new AxiosError_default("options must be an object", AxiosError_default.ERR_BAD_OPTION_VALUE);
  }
  const keys = Object.keys(options);
  let i = keys.length;
  while (i-- > 0) {
    const opt = keys[i];
    const validator = Object.prototype.hasOwnProperty.call(schema, opt) ? schema[opt] : void 0;
    if (validator) {
      const value = options[opt];
      const result = value === void 0 || validator(value, opt, options);
      if (result !== true) {
        throw new AxiosError_default(
          "option " + opt + " must be " + result,
          AxiosError_default.ERR_BAD_OPTION_VALUE
        );
      }
      continue;
    }
    if (allowUnknown !== true) {
      throw new AxiosError_default("Unknown option " + opt, AxiosError_default.ERR_BAD_OPTION);
    }
  }
}
var validator_default = {
  assertOptions,
  validators
};

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/core/Axios.js
var validators2 = validator_default.validators;
var Axios = class {
  constructor(instanceConfig) {
    this.defaults = instanceConfig || {};
    this.interceptors = {
      request: new InterceptorManager_default(),
      response: new InterceptorManager_default()
    };
  }
  /**
   * Dispatch a request
   *
   * @param {String|Object} configOrUrl The config specific for this request (merged with this.defaults)
   * @param {?Object} config
   *
   * @returns {Promise} The Promise to be fulfilled
   */
  async request(configOrUrl, config) {
    try {
      return await this._request(configOrUrl, config);
    } catch (err) {
      if (err instanceof Error) {
        try {
          let dummy = {};
          Error.captureStackTrace ? Error.captureStackTrace(dummy) : dummy = new Error();
          const dummyStack = dummy.stack;
          let stack = "";
          if (typeof dummyStack === "string") {
            const firstNewlineIndex = dummyStack.indexOf("\n");
            stack = firstNewlineIndex === -1 ? "" : dummyStack.slice(firstNewlineIndex + 1);
          }
          if (!err.stack) {
            err.stack = stack;
          } else if (stack) {
            const firstNewlineIndex = stack.indexOf("\n");
            const secondNewlineIndex = firstNewlineIndex === -1 ? -1 : stack.indexOf("\n", firstNewlineIndex + 1);
            const stackWithoutTwoTopLines = secondNewlineIndex === -1 ? "" : stack.slice(secondNewlineIndex + 1);
            if (!String(err.stack).endsWith(stackWithoutTwoTopLines)) {
              err.stack += "\n" + stack;
            }
          }
        } catch (e) {
        }
      }
      throw err;
    }
  }
  _request(configOrUrl, config) {
    if (typeof configOrUrl === "string") {
      config = config || {};
      config.url = configOrUrl;
    } else {
      config = configOrUrl || {};
    }
    config = mergeConfig(this.defaults, config);
    const { transitional: transitional2, paramsSerializer, headers } = config;
    if (transitional2 !== void 0) {
      validator_default.assertOptions(
        transitional2,
        {
          silentJSONParsing: validators2.transitional(validators2.boolean),
          forcedJSONParsing: validators2.transitional(validators2.boolean),
          clarifyTimeoutError: validators2.transitional(validators2.boolean),
          legacyInterceptorReqResOrdering: validators2.transitional(validators2.boolean),
          advertiseZstdAcceptEncoding: validators2.transitional(validators2.boolean),
          validateStatusUndefinedResolves: validators2.transitional(validators2.boolean)
        },
        false
      );
    }
    if (paramsSerializer != null) {
      if (utils_default.isFunction(paramsSerializer)) {
        config.paramsSerializer = {
          serialize: paramsSerializer
        };
      } else {
        validator_default.assertOptions(
          paramsSerializer,
          {
            encode: validators2.function,
            serialize: validators2.function
          },
          true
        );
      }
    }
    if (config.allowAbsoluteUrls !== void 0) {
    } else if (this.defaults.allowAbsoluteUrls !== void 0) {
      config.allowAbsoluteUrls = this.defaults.allowAbsoluteUrls;
    } else {
      config.allowAbsoluteUrls = true;
    }
    validator_default.assertOptions(
      config,
      {
        baseUrl: validators2.spelling("baseURL"),
        withXsrfToken: validators2.spelling("withXSRFToken")
      },
      true
    );
    config.method = (utils_default.getSafeProp(config, "method") || utils_default.getSafeProp(this.defaults, "method") || "get").toLowerCase();
    let contextHeaders = headers && utils_default.merge(headers.common, headers[config.method]);
    headers && utils_default.forEach(methodList_default.concat("common"), (method) => {
      delete headers[method];
    });
    config.headers = AxiosHeaders_default.concat(contextHeaders, headers);
    const requestInterceptorChain = [];
    let synchronousRequestInterceptors = true;
    this.interceptors.request.forEach(function unshiftRequestInterceptors(interceptor) {
      if (typeof interceptor.runWhen === "function" && interceptor.runWhen(config) === false) {
        return;
      }
      synchronousRequestInterceptors = synchronousRequestInterceptors && interceptor.synchronous;
      const transitional3 = config.transitional || transitional_default;
      const legacyInterceptorReqResOrdering = transitional3 && transitional3.legacyInterceptorReqResOrdering;
      if (legacyInterceptorReqResOrdering) {
        requestInterceptorChain.unshift(interceptor.fulfilled, interceptor.rejected);
      } else {
        requestInterceptorChain.push(interceptor.fulfilled, interceptor.rejected);
      }
    });
    const responseInterceptorChain = [];
    this.interceptors.response.forEach(function pushResponseInterceptors(interceptor) {
      responseInterceptorChain.push(interceptor.fulfilled, interceptor.rejected);
    });
    let promise;
    let i = 0;
    let len;
    if (!synchronousRequestInterceptors) {
      const chain = [dispatchRequest.bind(this), void 0];
      chain.unshift(...requestInterceptorChain);
      chain.push(...responseInterceptorChain);
      len = chain.length;
      promise = Promise.resolve(config);
      while (i < len) {
        promise = promise.then(chain[i++], chain[i++]);
      }
      return promise;
    }
    len = requestInterceptorChain.length;
    let newConfig = config;
    while (i < len) {
      const onFulfilled = requestInterceptorChain[i++];
      const onRejected = requestInterceptorChain[i++];
      try {
        newConfig = onFulfilled ? onFulfilled(newConfig) : newConfig;
      } catch (error) {
        if (!onRejected) {
          promise = Promise.reject(error);
          break;
        }
        try {
          const rejectedResult = onRejected.call(this, error);
          if (utils_default.isThenable(rejectedResult)) {
            promise = Promise.resolve(rejectedResult).then(
              () => dispatchRequest.call(this, newConfig)
            );
          }
        } catch (rejectedError) {
          promise = Promise.reject(rejectedError);
        }
        break;
      }
    }
    if (!promise) {
      try {
        promise = dispatchRequest.call(this, newConfig);
      } catch (error) {
        promise = Promise.reject(error);
      }
    }
    i = 0;
    len = responseInterceptorChain.length;
    while (i < len) {
      promise = promise.then(responseInterceptorChain[i++], responseInterceptorChain[i++]);
    }
    return promise;
  }
  getUri(config) {
    config = mergeConfig(this.defaults, config);
    const fullPath = buildFullPath(config.baseURL, config.url, config.allowAbsoluteUrls, config);
    return buildURL(fullPath, config.params, config.paramsSerializer);
  }
};
utils_default.forEach(["delete", "get", "head", "options"], function forEachMethodNoData(method) {
  Axios.prototype[method] = function(url2, config) {
    return this.request(
      mergeConfig(config || {}, {
        method,
        url: url2,
        data: config && utils_default.hasOwnProp(config, "data") ? config.data : void 0
      })
    );
  };
});
utils_default.forEach(["post", "put", "patch", "query"], function forEachMethodWithData(method) {
  function generateHTTPMethod(isForm) {
    return function httpMethod(url2, data, config) {
      return this.request(
        mergeConfig(config || {}, {
          method,
          headers: isForm ? {
            "Content-Type": "multipart/form-data"
          } : {},
          url: url2,
          data
        })
      );
    };
  }
  Axios.prototype[method] = generateHTTPMethod();
  if (method !== "query") {
    Axios.prototype[method + "Form"] = generateHTTPMethod(true);
  }
});
var Axios_default = Axios;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/cancel/CancelToken.js
var CancelToken = class _CancelToken {
  constructor(executor) {
    if (typeof executor !== "function") {
      throw new TypeError("executor must be a function.");
    }
    let resolvePromise;
    this.promise = new Promise(function promiseExecutor(resolve) {
      resolvePromise = resolve;
    });
    const token = this;
    this.promise.then((cancel) => {
      if (!token._listeners) return;
      let i = token._listeners.length;
      while (i-- > 0) {
        token._listeners[i](cancel);
      }
      token._listeners = null;
    });
    this.promise.then = (onfulfilled) => {
      let _resolve;
      const promise = new Promise((resolve) => {
        token.subscribe(resolve);
        _resolve = resolve;
      }).then(onfulfilled);
      promise.cancel = function reject() {
        token.unsubscribe(_resolve);
      };
      return promise;
    };
    executor(function cancel(message, config, request) {
      if (token.reason) {
        return;
      }
      token.reason = new CanceledError_default(message, config, request);
      resolvePromise(token.reason);
    });
  }
  /**
   * Throws a `CanceledError` if cancellation has been requested.
   */
  throwIfRequested() {
    if (this.reason) {
      throw this.reason;
    }
  }
  /**
   * Subscribe to the cancel signal
   */
  subscribe(listener) {
    if (this.reason) {
      listener(this.reason);
      return;
    }
    if (this._listeners) {
      this._listeners.push(listener);
    } else {
      this._listeners = [listener];
    }
  }
  /**
   * Unsubscribe from the cancel signal
   */
  unsubscribe(listener) {
    if (!this._listeners) {
      return;
    }
    const index2 = this._listeners.indexOf(listener);
    if (index2 !== -1) {
      this._listeners.splice(index2, 1);
    }
  }
  toAbortSignal() {
    const controller = new AbortController();
    const abort = (err) => {
      controller.abort(err);
    };
    this.subscribe(abort);
    controller.signal.unsubscribe = () => this.unsubscribe(abort);
    return controller.signal;
  }
  /**
   * Returns an object that contains a new `CancelToken` and a function that, when called,
   * cancels the `CancelToken`.
   */
  static source() {
    let cancel;
    const token = new _CancelToken(function executor(c) {
      cancel = c;
    });
    return {
      token,
      cancel
    };
  }
};
var CancelToken_default = CancelToken;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/spread.js
function spread(callback) {
  return function wrap(arr) {
    return callback.apply(null, arr);
  };
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/isAxiosError.js
function isAxiosError(payload) {
  return utils_default.isObject(payload) && payload.isAxiosError === true;
}

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/helpers/HttpStatusCode.js
var HttpStatusCode = {
  Continue: 100,
  SwitchingProtocols: 101,
  Processing: 102,
  EarlyHints: 103,
  Ok: 200,
  Created: 201,
  Accepted: 202,
  NonAuthoritativeInformation: 203,
  NoContent: 204,
  ResetContent: 205,
  PartialContent: 206,
  MultiStatus: 207,
  AlreadyReported: 208,
  ImUsed: 226,
  MultipleChoices: 300,
  MovedPermanently: 301,
  Found: 302,
  SeeOther: 303,
  NotModified: 304,
  UseProxy: 305,
  Unused: 306,
  TemporaryRedirect: 307,
  PermanentRedirect: 308,
  BadRequest: 400,
  Unauthorized: 401,
  PaymentRequired: 402,
  Forbidden: 403,
  NotFound: 404,
  MethodNotAllowed: 405,
  NotAcceptable: 406,
  ProxyAuthenticationRequired: 407,
  RequestTimeout: 408,
  Conflict: 409,
  Gone: 410,
  LengthRequired: 411,
  PreconditionFailed: 412,
  /**
   * @deprecated Use `ContentTooLarge` instead.
   */
  PayloadTooLarge: 413,
  ContentTooLarge: 413,
  UriTooLong: 414,
  UnsupportedMediaType: 415,
  RangeNotSatisfiable: 416,
  ExpectationFailed: 417,
  ImATeapot: 418,
  MisdirectedRequest: 421,
  /**
   * @deprecated Use `UnprocessableContent` instead.
   */
  UnprocessableEntity: 422,
  UnprocessableContent: 422,
  Locked: 423,
  FailedDependency: 424,
  TooEarly: 425,
  UpgradeRequired: 426,
  PreconditionRequired: 428,
  TooManyRequests: 429,
  RequestHeaderFieldsTooLarge: 431,
  UnavailableForLegalReasons: 451,
  InternalServerError: 500,
  NotImplemented: 501,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
  HttpVersionNotSupported: 505,
  VariantAlsoNegotiates: 506,
  InsufficientStorage: 507,
  LoopDetected: 508,
  NotExtended: 510,
  NetworkAuthenticationRequired: 511,
  WebServerReturnsAnUnknownError: 520,
  WebServerIsDown: 521,
  ConnectionTimedOut: 522,
  OriginIsUnreachable: 523,
  TimeoutOccurred: 524,
  SslHandshakeFailed: 525,
  InvalidSslCertificate: 526
};
Object.entries(HttpStatusCode).forEach(([key, value]) => {
  if (HttpStatusCode[value] === void 0) {
    HttpStatusCode[value] = key;
  }
});
var HttpStatusCode_default = HttpStatusCode;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/lib/axios.js
function createInstance(defaultConfig) {
  const context = new Axios_default(defaultConfig);
  const instance = bind(Axios_default.prototype.request, context);
  utils_default.extend(instance, Axios_default.prototype, context, { allOwnKeys: true });
  utils_default.extend(instance, context, null, { allOwnKeys: true });
  instance.create = function create3(instanceConfig) {
    return createInstance(mergeConfig(defaultConfig, instanceConfig));
  };
  return instance;
}
var axios = createInstance(defaults_default);
axios.Axios = Axios_default;
axios.CanceledError = CanceledError_default;
axios.CancelToken = CancelToken_default;
axios.isCancel = isCancel;
axios.VERSION = VERSION;
axios.toFormData = toFormData_default;
axios.AxiosError = AxiosError_default;
axios.Cancel = axios.CanceledError;
axios.all = function all(promises) {
  return Promise.all(promises);
};
axios.spread = spread;
axios.isAxiosError = isAxiosError;
axios.mergeConfig = mergeConfig;
axios.AxiosHeaders = AxiosHeaders_default;
axios.formToJSON = (thing) => formDataToJSON_default(utils_default.isHTMLForm(thing) ? new FormData(thing) : thing);
axios.getAdapter = adapters_default.getAdapter;
axios.HttpStatusCode = HttpStatusCode_default;
axios.default = axios;
var axios_default = axios;

// ../../../node_modules/.pnpm/axios@1.20.0/node_modules/axios/index.js
var {
  Axios: Axios2,
  AxiosError: AxiosError2,
  CanceledError: CanceledError2,
  isCancel: isCancel2,
  CancelToken: CancelToken2,
  VERSION: VERSION2,
  all: all2,
  Cancel,
  isAxiosError: isAxiosError2,
  spread: spread2,
  toFormData: toFormData2,
  AxiosHeaders: AxiosHeaders2,
  HttpStatusCode: HttpStatusCode2,
  formToJSON,
  getAdapter: getAdapter2,
  mergeConfig: mergeConfig2,
  create
} = axios_default;

// ../web-app/src/api/desktopGate.ts
function applyDesktopGate(instance) {
  try {
    const w = window;
    if (w.__LOY_GATE__) {
      w.__LOY_GATE__.register(instance);
      return;
    }
    (w.__LOY_GATE_QUEUE__ ??= []).push(instance);
  } catch {
  }
}

// ../../../node_modules/.pnpm/zustand@5.0.15_@types+react_fdd5e4db9f03d6afec154e18a23ace98/node_modules/zustand/esm/vanilla.mjs
var createStoreImpl = (createState) => {
  let state2;
  const listeners = /* @__PURE__ */ new Set();
  const setState = (partial, replace) => {
    const nextState = typeof partial === "function" ? partial(state2) : partial;
    if (!Object.is(nextState, state2)) {
      const previousState = state2;
      state2 = (replace != null ? replace : typeof nextState !== "object" || nextState === null) ? nextState : Object.assign({}, state2, nextState);
      listeners.forEach((listener) => listener(state2, previousState));
    }
  };
  const getState = () => state2;
  const getInitialState = () => initialState;
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const api = { setState, getState, getInitialState, subscribe };
  const initialState = state2 = createState(setState, getState, api);
  return api;
};
var createStore = (createState) => createState ? createStoreImpl(createState) : createStoreImpl;

// ../../../node_modules/.pnpm/zustand@5.0.15_@types+react_fdd5e4db9f03d6afec154e18a23ace98/node_modules/zustand/esm/react.mjs
var import_react = __toESM(require_react(), 1);
var identity = (arg) => arg;
function useStore(api, selector = identity) {
  const slice = import_react.default.useSyncExternalStore(
    api.subscribe,
    import_react.default.useCallback(() => selector(api.getState()), [api, selector]),
    import_react.default.useCallback(() => selector(api.getInitialState()), [api, selector])
  );
  import_react.default.useDebugValue(slice);
  return slice;
}
var createImpl = (createState) => {
  const api = createStore(createState);
  const useBoundStore = (selector) => useStore(api, selector);
  Object.assign(useBoundStore, api);
  return useBoundStore;
};
var create2 = (createState) => createState ? createImpl(createState) : createImpl;

// ../web-app/src/utils/safeStorage.ts
function safeGetItem(key) {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    console.debug("[safeStorage] \u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u8BFB\u53D6\u964D\u7EA7\u4E3A null:", key, e);
    return null;
  }
}
function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.debug("[safeStorage] \u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u5199\u5165\u8DF3\u8FC7\uFF08\u4EC5\u5185\u5B58\u751F\u6548\uFF09:", key, e);
  }
}
function safeRemoveItem(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    console.debug("[safeStorage] \u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u5220\u9664\u8DF3\u8FC7:", key, e);
  }
}
var safeStorage = { getItem: safeGetItem, setItem: safeSetItem, removeItem: safeRemoveItem };

// ../web-app/src/stores/authStore.ts
var ACCESS_TOKEN_KEY = "loy_web_access_token";
var REFRESH_TOKEN_KEY = "loy_web_refresh_token";
var CACHED_IS_TESTER_KEY = "cached_is_tester";
function resolveTester(account) {
  const flag = account?.is_tester;
  if (typeof flag === "boolean") {
    try {
      localStorage.setItem(CACHED_IS_TESTER_KEY, flag ? "1" : "0");
    } catch {
    }
    return flag;
  }
  try {
    return localStorage.getItem(CACHED_IS_TESTER_KEY) === "1";
  } catch {
    return false;
  }
}
function readCachedTester() {
  try {
    return localStorage.getItem(CACHED_IS_TESTER_KEY) === "1";
  } catch {
    return false;
  }
}
function getAccessToken() {
  return safeStorage.getItem(ACCESS_TOKEN_KEY);
}
function getRefreshToken() {
  return safeStorage.getItem(REFRESH_TOKEN_KEY);
}
function setTokens(access, refresh) {
  safeStorage.setItem(ACCESS_TOKEN_KEY, access);
  safeStorage.setItem(REFRESH_TOKEN_KEY, refresh);
}
function clearTokens() {
  safeStorage.removeItem(ACCESS_TOKEN_KEY);
  safeStorage.removeItem(REFRESH_TOKEN_KEY);
}
var useAuthStore = create2((set) => ({
  account: null,
  player: null,
  loading: false,
  error: null,
  isTester: readCachedTester(),
  avatarUrl: null,
  setSession: (session2) => {
    setTokens(session2.access_token, session2.refresh_token);
    set({ account: session2.account, player: session2.player ?? null, loading: false, error: null, isTester: resolveTester(session2.account), avatarUrl: null });
  },
  clearSession: () => {
    clearTokens();
    set({ account: null, player: null, loading: false, error: null, isTester: readCachedTester(), avatarUrl: null });
  },
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error, loading: false }),
  setAccount: (account) => set({ account, isTester: resolveTester(account) }),
  setAvatarUrl: (avatarUrl) => set({ avatarUrl })
}));

// ../web-app/src/analytics/trackEvents.generated.ts
var TrackEvents = {
  /** 应用启动（冷启动 / 页面加载）。首次启动须上报，用于区分「新装用户」与「回访用户」。 */
  APP_LAUNCH: "app_launch",
  /** 会话开始（首事件，或空闲 ≥30 分钟后重新开始）。DAU / 留存 / 粘性的唯一计算源（ADR-048 AD-7）。 */
  SESSION_START: "session_start",
  /** 会话结束（切分时上报）。 */
  SESSION_END: "session_end",
  /** 进入后台（Web / Windows 用 visibilitychange；Android 用 ProcessLifecycleOwner）。 */
  APP_BACKGROUND: "app_background",
  /** 回到前台。 */
  APP_FOREGROUND: "app_foreground",
  /** 注册成功。拉新漏斗的关键节点。 */
  USER_REGISTER: "user_register",
  /** 登录成功（含会话恢复的自动登录）。 */
  USER_LOGIN: "user_login",
  /** 隐私政策同意状态变更（ADR-027 门禁）。 */
  PRIVACY_CONSENT_CHANGED: "privacy_consent_changed",
  /** 页面浏览（进入页面时上报，全量自动挂载）。 */
  PAGE_VIEW: "page_view",
  /** 离开页面时上报（携带停留时长）；停留 <1s 的忽略以减少噪音。 */
  PAGE_LEAVE: "page_leave",
  /** 查看精灵详情。 */
  PET_DETAIL_VIEW: "pet_detail_view",
  /** 查看技能详情。 */
  SKILL_DETAIL_VIEW: "skill_detail_view",
  /** 查看属性克制表。 */
  TYPE_CHART_VIEW: "type_chart_view",
  /** 查看术语表。 */
  TERM_GLOSSARY_VIEW: "term_glossary_view",
  /** 使用伤害计算器（完成一次计算）。 */
  DAMAGE_CALC_USE: "damage_calc_use",
  /** 查看速度线排行。 */
  SPEED_RANKING_VIEW: "speed_ranking_view",
  /** 使用精灵对比工具。 */
  PET_COMPARE_USE: "pet_compare_use",
  /** 查看数据枢纽。 */
  DATA_HUB_VIEW: "data_hub_view",
  /** 新建阵容。 */
  TEAM_CREATE: "team_create",
  /** 保存阵容编辑（核心动作 A）。体现用户已完成一次有实际投入的配置行为。 */
  TEAM_EDIT_SAVE: "team_edit_save",
  /** 使用阵容码 / 截图识别导入。 */
  LINEUP_SCAN_USE: "lineup_scan_use",
  /** 分享阵容（生成分享图 / 分享链接）。 */
  LINEUP_SHARE: "lineup_share",
  /** ADR-089 阵容漏斗第 3 层：发布阵容到广场。与 team_edit_save（第 1 层保存）配合度量「保存→发布」转化。 */
  TEAM_PUBLISH_PLAZA: "team_publish_plaza",
  /** ADR-089 阵容漏斗第 2 层：云同步上传（POST /teams/sync|incremental）。trigger 维度区分手动按钮与保存后自动触发，度量自动同步上线效果。 */
  TEAM_SYNC_UPLOAD: "team_sync_upload",
  /** 进入匹配队列。 */
  MATCHMAKING_ENTER: "matchmaking_enter",
  /** 对局开始。 */
  BATTLE_START: "battle_start",
  /** 对局结束（核心动作 B）。完成一局是黏性最强的行为信号。 */
  BATTLE_END: "battle_end",
  /** 查看对局复盘。 */
  BATTLE_REPLAY_VIEW: "battle_replay_view",
  /** 开启悬浮助手（能力入口，Windows / Android 特有能力）。悬浮助手为各端主推内容与唯一付费点（用户 2026-09-20 裁定），本域事件构成商业化漏斗的骨架。 */
  ASSISTANT_ENABLE: "assistant_enable",
  /** 助手入口曝光（悬浮球 / 首页卡片 / 菜单入口）。漏斗顶部的分母事件：曝光→开启转化率衡量入口与引导质量。 */
  ASSISTANT_ENTRY_VIEW: "assistant_entry_view",
  /** 助手首次达到可用状态（悬浮窗权限授予 / 校准完成 / 绑定就绪）。安装→可用是 Android 悬浮窗权限流程的最大流失点，必须单独观测。 */
  ASSISTANT_SETUP_COMPLETE: "assistant_setup_complete",
  /** 玩家采纳了军师建议（实际动作与建议一致）。衡量 AI 建议的真实价值交付（HEART「任务成功」维度），是付费价值主张的核心证据；与 assistant_advice_shown 配对得出采纳率。 */
  ASSISTANT_ADVICE_FOLLOWED: "assistant_advice_followed",
  /** 付费点曝光（升级页 / 功能解锁墙 / 额度提示）。assistant 为唯一付费点，本事件是商业化漏斗的核心观测面；支付成功以服务端账单为准，不在客户端埋付费成功事件（L1-016 单一口径）。 */
  ASSISTANT_PAYWALL_VIEW: "assistant_paywall_view",
  /** 在付费点点击升级 / 解锁。付费意图的直接信号；与 view 配对得出付费点转化率。 */
  ASSISTANT_PAYWALL_CLICK: "assistant_paywall_click",
  /** 尝试使用悬浮助手但洛奕币余额不足（服务端 400 insufficient_balance；扣币制 5 币/局，见 routes/coins.rs）。扣币制（唯一付费点）下最重要的转化信号；与随后的广告奖励 / 每日登录 / 未来充值行为关联，得出「不足→获取」转化率。 */
  ASSISTANT_COIN_INSUFFICIENT: "assistant_coin_insufficient",
  /** 触发悬浮助手识别（热键 / 悬浮球）。 */
  ASSISTANT_SCAN_TRIGGER: "assistant_scan_trigger",
  /** 悬浮助手页面浏览（ADR-206 三页 IA：推断 / 速度线 / AI军师 / 验证）。用于 IA 切换对比（3page 占比）与验证面使用率——旧五区退场判定（5page 占比归零）以本事件为唯一依据。 */
  OVERLAY_PAGE: "overlay_page",
  /** 悬浮助手成功给出建议（核心动作 C）。差异化核心能力，其渗透率是产品价值的关键指标。 */
  ASSISTANT_ADVICE_SHOWN: "assistant_advice_shown",
  /** 发布文章 / 攻略。内容生产侧指标。 */
  ARTICLE_PUBLISH: "article_publish",
  /** 发表图鉴评论。 */
  DEX_COMMENT_POST: "dex_comment_post",
  /** 点击「支持作者」入口。 */
  SUPPORT_AUTHOR_CLICK: "support_author_click",
  /** 使用邀请码（兑换成功）。 */
  INVITATION_USE: "invitation_use",
  /** 功能性失败（非崩溃：接口失败、解析失败、操作被拒等）。用于定位「功能不可用」而非「程序崩了」。 */
  FEATURE_ERROR: "feature_error",
  /** 搜索零结果（数据缺口信号，如用户搜索了库里没有的精灵）。 */
  SEARCH_NO_RESULT: "search_no_result",
  /** 客户端感知的接口失败（ADR-203 D8）。服务端 nginx 只看得到自己发出的响应，看不到端上超时 / 断网 / 网关错误——本事件补齐「用户实际遇到多少失败」。只记服务端 5xx 与网络层失败；4xx 属业务预期（未登录 / 无权限 / 参数校验）不埋，避免噪声淹没真实故障。同一 endpoint × status 60s 内只上报一次（防断网时的重试风暴）。 */
  API_ERROR: "api_error",
  /** 悬浮助手「排名 / 段位」屏幕识别结果（ADR-203 D8，DBT-STATS-016 的可观测化）。一场对局的首发界面探测一次：命中与否直接量化识别缺口——缺读数不是「0 名」，是没识别到。 */
  ASSISTANT_RANK_VISION: "assistant_rank_vision",
  /** 上报队列健康（ADR-203 D8，ADR-177 持久化队列的客户端侧指标）。只在上传失败 / 丢弃时上报——一局都没丢不需要事件，故本事件量应长期为 0。 */
  UPLOAD_QUEUE: "upload_queue"
};
var ALL_TRACK_EVENTS = [
  TrackEvents.APP_LAUNCH,
  TrackEvents.SESSION_START,
  TrackEvents.SESSION_END,
  TrackEvents.APP_BACKGROUND,
  TrackEvents.APP_FOREGROUND,
  TrackEvents.USER_REGISTER,
  TrackEvents.USER_LOGIN,
  TrackEvents.PRIVACY_CONSENT_CHANGED,
  TrackEvents.PAGE_VIEW,
  TrackEvents.PAGE_LEAVE,
  TrackEvents.PET_DETAIL_VIEW,
  TrackEvents.SKILL_DETAIL_VIEW,
  TrackEvents.TYPE_CHART_VIEW,
  TrackEvents.TERM_GLOSSARY_VIEW,
  TrackEvents.DAMAGE_CALC_USE,
  TrackEvents.SPEED_RANKING_VIEW,
  TrackEvents.PET_COMPARE_USE,
  TrackEvents.DATA_HUB_VIEW,
  TrackEvents.TEAM_CREATE,
  TrackEvents.TEAM_EDIT_SAVE,
  TrackEvents.LINEUP_SCAN_USE,
  TrackEvents.LINEUP_SHARE,
  TrackEvents.TEAM_PUBLISH_PLAZA,
  TrackEvents.TEAM_SYNC_UPLOAD,
  TrackEvents.MATCHMAKING_ENTER,
  TrackEvents.BATTLE_START,
  TrackEvents.BATTLE_END,
  TrackEvents.BATTLE_REPLAY_VIEW,
  TrackEvents.ASSISTANT_ENABLE,
  TrackEvents.ASSISTANT_ENTRY_VIEW,
  TrackEvents.ASSISTANT_SETUP_COMPLETE,
  TrackEvents.ASSISTANT_ADVICE_FOLLOWED,
  TrackEvents.ASSISTANT_PAYWALL_VIEW,
  TrackEvents.ASSISTANT_PAYWALL_CLICK,
  TrackEvents.ASSISTANT_COIN_INSUFFICIENT,
  TrackEvents.ASSISTANT_SCAN_TRIGGER,
  TrackEvents.OVERLAY_PAGE,
  TrackEvents.ASSISTANT_ADVICE_SHOWN,
  TrackEvents.ARTICLE_PUBLISH,
  TrackEvents.DEX_COMMENT_POST,
  TrackEvents.SUPPORT_AUTHOR_CLICK,
  TrackEvents.INVITATION_USE,
  TrackEvents.FEATURE_ERROR,
  TrackEvents.SEARCH_NO_RESULT,
  TrackEvents.API_ERROR,
  TrackEvents.ASSISTANT_RANK_VISION,
  TrackEvents.UPLOAD_QUEUE
];
var CORE_ACTION_EVENTS = [
  TrackEvents.TEAM_EDIT_SAVE,
  TrackEvents.BATTLE_END,
  TrackEvents.ASSISTANT_ADVICE_SHOWN
];

// ../web-app/src/service/apiErrorTracker.ts
var THROTTLE_MS = 6e4;
var EXCLUDED_ENDPOINTS = /* @__PURE__ */ new Set(["update-events", "analytics", "admin"]);
var lastSentAt = /* @__PURE__ */ new Map();
var sink = null;
function endpointOf(url2) {
  if (!url2) return "unknown";
  const path = url2.split("?")[0]?.split("#")[0] ?? "";
  const withoutHost = path.replace(/^[a-z]+:\/\/[^/]+/i, "");
  const first = withoutHost.split("/").find((seg) => seg.length > 0);
  return (first ?? "root").toLowerCase().slice(0, 32);
}
function shouldReport(status2) {
  if (status2 === void 0 || status2 === 0) return true;
  return status2 >= 500;
}
function noteApiError(input) {
  try {
    const status2 = input.status ?? 0;
    if (!shouldReport(input.status)) return;
    const endpoint = endpointOf(input.url);
    if (EXCLUDED_ENDPOINTS.has(endpoint)) return;
    const method = (input.method ?? "GET").toUpperCase().slice(0, 8);
    const phase = input.timeout ? "timeout" : status2 === 0 ? "network" : "http";
    const key = `${method}|${endpoint}|${status2}`;
    const nowMs = Date.now();
    const last = lastSentAt.get(key);
    if (last !== void 0 && nowMs - last < THROTTLE_MS) return;
    lastSentAt.set(key, nowMs);
    sink?.(TrackEvents.API_ERROR, {
      method,
      endpoint,
      status: status2,
      phase,
      ...typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs) ? { latency_ms: Math.max(0, Math.round(input.latencyMs)) } : {}
    });
  } catch {
  }
}

// ../web-app/src/api/client.ts
var isRefreshing = false;
var pendingQueue = [];
var SESSION_EXPIRED_EVENT = "loy:web-session-expired";
var client = axios_default.create({
  baseURL: "/api",
  timeout: 3e4,
  headers: { "Content-Type": "application/json" }
});
applyDesktopGate(client);
client.interceptors.request.use((config) => {
  config._startedAt = Date.now();
  const token = getAccessToken();
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && config.headers) {
    config.headers["X-Client-Platform"] = "windows";
  }
  return config;
});
client.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    noteApiError({
      method: originalRequest?.method,
      url: originalRequest?.url,
      status: error.response?.status,
      latencyMs: originalRequest?._startedAt !== void 0 ? Date.now() - originalRequest._startedAt : void 0,
      timeout: error.code === "ECONNABORTED" || error.code === "ETIMEDOUT"
    });
    if (!originalRequest) return Promise.reject(error);
    if (error.response?.status !== 401 || originalRequest._isRetry) {
      return Promise.reject(error);
    }
    originalRequest._isRetry = true;
    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        pendingQueue.push({ resolve, reject });
      }).then((token) => {
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${token}`;
        }
        return client(originalRequest);
      });
    }
    isRefreshing = true;
    const doRefresh = () => {
      const refreshToken = getRefreshToken();
      if (!refreshToken) return Promise.reject(new Error("No refresh token"));
      return axios_default.post("/api/auth/refresh", { refresh_token: refreshToken });
    };
    try {
      let response;
      try {
        response = await doRefresh();
      } catch {
        response = await doRefresh();
      }
      const { access_token, refresh_token } = response.data;
      setTokens(access_token, refresh_token);
      pendingQueue.forEach((p) => p.resolve(access_token));
      pendingQueue = [];
      if (originalRequest.headers) {
        originalRequest.headers.Authorization = `Bearer ${access_token}`;
      }
      return client(originalRequest);
    } catch (refreshError) {
      pendingQueue.forEach((p) => p.reject(refreshError));
      pendingQueue = [];
      const authInvalid = Boolean(refreshError?.response);
      if (authInvalid && getRefreshToken()) {
        useAuthStore.getState().clearSession();
        window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
      }
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  }
);

// src/lib/assistantDiagnostics.ts
var MAX_AGE_MS = 7 * 24 * 3600 * 1e3;
var DEDUPE_MS = 5 * 60 * 1e3;
var BACKGROUND_FLUSH_MS = 5 * 60 * 1e3;
var MAX_BACKOFF_MS = 6 * 3600 * 1e3;

// src/lib/bannerEvidence.ts
var current = null;
function resetBannerEvidence() {
  current = null;
}

// src/data/protocolBuiltinSkills.ts
var WISH_ELEMENT_BY_DAM_TYPE = {
  2: "\u666E\u901A",
  3: "\u8349",
  4: "\u706B",
  5: "\u6C34",
  6: "\u5149",
  8: "\u5730",
  9: "\u51B0",
  10: "\u9F99",
  11: "\u7535",
  12: "\u6BD2",
  13: "\u866B",
  14: "\u6B66",
  15: "\u7FFC",
  16: "\u840C",
  17: "\u5E7D",
  18: "\u6076",
  19: "\u673A\u68B0",
  20: "\u5E7B"
};
function wishVariantLabel(skillId) {
  const core = skillId >= 7700001 && skillId <= 7700019;
  const counter = skillId >= 7700101 && skillId <= 7700119;
  if (!core && !counter) return null;
  const damType = core ? skillId - 7700001 + 2 : skillId - 7700101 + 2;
  const element = WISH_ELEMENT_BY_DAM_TYPE[damType];
  const base = counter ? "\u5E94\u5BF9\uFF01\u613F\u529B\u51B2\u51FB" : "\u613F\u529B\u51B2\u51FB";
  return element ? { name: `${base}\uFF08${element}\u7CFB\uFF09`, short: `\u613F\xB7${element}` } : { name: base, short: "\u613F\xB7?" };
}
var PROTOCOL_BUILTIN_SKILL_NAMES = {
  7000010: "\u805A\u80FD",
  7140091: "\u5E94\u5BF9\uFF01\u65A9\u65AD",
  7080131: "\u5E94\u5BF9\uFF01\u5730\u523A",
  7050201: "\u5E94\u5BF9\uFF01\u6C34\u5203",
  7130321: "\u5E94\u5BF9\uFF01\u866B\u7ED3\u9635",
  7130330: "\u632F\u7FC5"
  // 愿力冲击变体族（38 条，id 即系别；下方循环并入）。
};
for (let id = 7700001; id <= 7700019; id += 1) {
  const label = wishVariantLabel(id);
  if (label) PROTOCOL_BUILTIN_SKILL_NAMES[id] = label.name;
}
for (let id = 7700101; id <= 7700119; id += 1) {
  const label = wishVariantLabel(id);
  if (label) PROTOCOL_BUILTIN_SKILL_NAMES[id] = label.name;
}

// src/lib/protocolTruthFeed.ts
var truth = {
  my: null,
  enemy: null,
  lastAction: null,
  lastMagic: null,
  casts: [],
  roundNo: 0,
  roundActions: [],
  pendingUnattributed: [],
  speedObservation: null,
  statStages: { my: [], enemy: [] },
  statusBoard: { my: [], enemy: [] }
};
var roundBuckets = {
  magic: [],
  switch: [],
  trait: [],
  skill: [],
  faint: [],
  buff: []
};
var lastCastPetBySide = {};
var actionSeen = /* @__PURE__ */ new Set();
var protocolDeaths = /* @__PURE__ */ new Set();
var killerClusterByVictim = /* @__PURE__ */ new Map();
function getProtocolDeathNames() {
  const out = /* @__PURE__ */ new Set();
  for (const key of protocolDeaths) out.add(key.slice(key.indexOf("|") + 1));
  return [...out];
}
var starterNameOverrides = {
  my: new Array(6).fill(null),
  enemy: new Array(6).fill(null)
};
var starterFormOverrides = {
  my: new Array(6).fill(null),
  enemy: new Array(6).fill(null)
};
var starterCorrectionApplier = null;
function registerStarterCorrectionApplier(fn) {
  starterCorrectionApplier = fn;
}
var activePetOverride = {};
var lastInjectSig = "";
var engineSlotMap = { my: null, enemy: null };
function flushEngineTruthInjection(force = false) {
  try {
    if (truth.my || truth.enemy) {
      const bothSideNames = new Set(
        (truth.my?.rosterNames ?? []).filter((n) => (truth.enemy?.rosterNames ?? []).includes(n))
      );
      const rowsOf = (t, side) => {
        const slotMap = side === "my" ? engineSlotMap.my : engineSlotMap.enemy;
        return (t?.rosterNames ?? []).map((nm, slotIdx) => {
          const hp = sideScopedGet(hpByNameAll, side, nm);
          const ambiguous = bothSideNames.has(nm);
          const kc = killerClusterByVictim.get(sideNameKey(side, nm)) ?? (ambiguous ? void 0 : killerClusterByVictim.get(sideNameKey("unknown", nm)));
          const killerName = kc != null ? clusterToName.get(kc) ?? "" : "";
          const rowIndex = slotMap && slotMap[slotIdx] >= 0 ? slotMap[slotIdx] : void 0;
          const energyNow = sideScopedGet(energyBySide, side, nm);
          const fxLedger = sideScopedGet(activeEffectsByPet, side, nm) ?? activeEffectsByPet.get(sideNameKey("unknown", nm)) ?? void 0;
          const effectsNow = fxLedger ? [...fxLedger.entries()].filter(([, st]) => st > 0).map(([id, stacks]) => ({ id, stacks, name: effectDisplayName(id) })) : void 0;
          const traitName = traitFor(nm);
          const rowEntity = getRosterEntityBySlot(side, slotIdx);
          return {
            name: nm,
            hp: hp ? hp.hp : -1,
            hpMax: hp ? hp.hpMax : -1,
            fainted: protocolDeaths.has(sideNameKey(side, nm)) || !ambiguous && protocolDeaths.has(sideNameKey("unknown", nm)),
            ...killerName ? { killerName } : {},
            ...rowIndex !== void 0 ? { index: rowIndex } : {},
            ...rowEntity != null ? { entityId: rowEntity } : {},
            ...traitName ? { traitName } : {},
            ...typeof energyNow === "number" ? { energy: energyNow } : {},
            ...effectsNow && effectsNow.length > 0 ? { effects: effectsNow } : {}
          };
        });
      };
      const myActive = truth.my?.activeName;
      const enemyActive = truth.enemy?.activeName;
      const mySlot = truth.my?.activeSlot;
      const enemySlot = truth.enemy?.activeSlot;
      const myActiveEntity = getActiveCreatureEntity("my");
      const enemyActiveEntity = getActiveCreatureEntity("enemy");
      const payload = {
        myIndex: 0,
        sides: { my: rowsOf(truth.my, "my"), enemy: rowsOf(truth.enemy, "enemy") },
        ...engineSlotMap.my || engineSlotMap.enemy ? { slotMaps: { my: engineSlotMap.my, enemy: engineSlotMap.enemy } } : {},
        ...mySlot != null && mySlot >= 0 || enemySlot != null && enemySlot >= 0 ? {
          activeSlots: {
            ...mySlot != null && mySlot >= 0 ? { my: mySlot } : {},
            ...enemySlot != null && enemySlot >= 0 ? { enemy: enemySlot } : {}
          }
        } : {},
        ...myActive || enemyActive ? {
          activeNames: {
            ...myActive ? { my: myActive } : {},
            ...enemyActive ? { enemy: enemyActive } : {}
          }
        } : {},
        ...myActiveEntity != null || enemyActiveEntity != null ? {
          activeEntities: {
            ...myActiveEntity != null ? { my: myActiveEntity } : {},
            ...enemyActiveEntity != null ? { enemy: enemyActiveEntity } : {}
          }
        } : {}
      };
      const sig = JSON.stringify(payload);
      if ((force || sig !== lastInjectSig) && payload.sides.my.length + payload.sides.enemy.length > 0) {
        if (!engineInjector) {
          const msg = "\u5F15\u64CE\u771F\u503C\u6CE8\u5165\u8DF3\u8FC7\uFF1A\u6CE8\u5165\u5668\u672A\u6CE8\u518C\uFF08wasm \u5C5E\u4E3B\u7A97\u53E3\u672A\u52A0\u8F7D mirror\uFF09";
          if (!injectFailLogged.has(msg)) {
            injectFailLogged.add(msg);
            diagLog("proto-truth", msg);
          }
        } else {
          try {
            const out = engineInjector(JSON.stringify(payload));
            lastInjectSig = sig;
            try {
              const receipt = out ? JSON.parse(out) : null;
              if (receipt) recordUnmappedEffects(receipt.effectsUnmappedIds);
            } catch {
            }
            try {
              engineSnapshotRefresher?.();
            } catch {
            }
            diagLog("proto-truth", `\u5F15\u64CE\u771F\u503C\u6CE8\u5165\uFF1A${out}\uFF08\u540D\u5355/HP/\u9635\u4EA1/\u51FA\u6218\u540D \u2192 \u4F1A\u8BDD\uFF09`);
          } catch (e) {
            const msg = `\u5F15\u64CE\u771F\u503C\u6CE8\u5165\u5931\u8D25\uFF08fn \u629B\u9519\uFF09\uFF1A${String(e)}`;
            if (!injectFailLogged.has(msg)) {
              injectFailLogged.add(msg);
              diagLog("proto-truth", msg);
            }
          }
        }
      }
    }
  } catch (e) {
    const msg = `\u5F15\u64CE\u771F\u503C\u6CE8\u5165\u901A\u9053\u5F02\u5E38\uFF1A${String(e)}`;
    if (!injectFailLogged.has(msg)) {
      injectFailLogged.add(msg);
      diagLog("proto-truth", msg);
    }
  }
}
var unmappedEffectLedger = /* @__PURE__ */ new Map();
function recordUnmappedEffects(rows) {
  if (!Array.isArray(rows)) return;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw;
    const id = typeof r.id === "number" ? r.id : 0;
    if (!id) continue;
    const side = r.side === 1 ? "enemy" : "my";
    const key = `${id}:${side}`;
    const pet = typeof r.pet === "string" ? r.pet : "";
    const name = typeof r.name === "string" ? r.name : "";
    const stacks = typeof r.stacks === "number" ? r.stacks : 1;
    const prev = unmappedEffectLedger.get(key);
    if (prev) {
      prev.lastSeenAt = now;
      prev.stacks = Math.max(prev.stacks, stacks);
      if (name && !prev.name) prev.name = name;
      if (pet && !prev.pets.includes(pet)) prev.pets.push(pet);
    } else {
      unmappedEffectLedger.set(key, {
        id,
        base: typeof r.base === "number" ? r.base : Math.floor(id / 10),
        name,
        side,
        stacks,
        pets: pet ? [pet] : [],
        firstSeenAt: now,
        lastSeenAt: now
      });
      diagLog(
        "proto-truth",
        `[\u673A\u5236\u7F3A\u53E3] \u672A\u6620\u5C04\u6548\u679C #${id}${name ? `\uFF08${name}\uFF09` : ""} \u4FA7=${side}${pet ? ` \u5BA0\u7269=${pet}` : ""} \u5C42=${stacks}`
      );
    }
  }
}
function flushEngineTruthNow(force = false) {
  flushEngineTruthInjection(force);
}
function flushEngineRenames(side, pairs) {
  const clean = pairs.filter((p) => p.old && p.new && p.old !== p.new);
  if (clean.length === 0) return null;
  if (!engineInjector) return null;
  try {
    return engineInjector(JSON.stringify({ myIndex: 0, renames: { [side]: clean } }));
  } catch (e) {
    const msg = `\u5F15\u64CE\u6539\u540D\u6CE8\u5165\u5931\u8D25\uFF08fn \u629B\u9519\uFF09\uFF1A${String(e)}`;
    if (!injectFailLogged.has(msg)) {
      injectFailLogged.add(msg);
      diagLog("proto-truth", msg);
    }
    return null;
  }
}
var clusterSkillIds = /* @__PURE__ */ new Map();
var clusterCastSkillIds = /* @__PURE__ */ new Map();
var clusterEquippedIds = /* @__PURE__ */ new Map();
var INTERNAL_ACTION_SKILL_ID_MIN = 7000012;
var INTERNAL_ACTION_SKILL_ID_MAX = 7000139;
var PLACEHOLDER_SKILL_NAMES = /* @__PURE__ */ new Set(["\u8D4B\u4E88\u6548\u679C\u7528\u6280\u80FD", "\uFF1F\uFF1F\uFF1F", "\u6587\u672C\u5F85\u8865\u5145", "\u649E\u51FB"]);
function isPlaceholderSkillDisplay(id) {
  if (id >= INTERNAL_ACTION_SKILL_ID_MIN && id <= INTERNAL_ACTION_SKILL_ID_MAX) return true;
  const name = PROTOCOL_BUILTIN_SKILL_NAMES[id] ?? skillById.get(id)?.name ?? "";
  return PLACEHOLDER_SKILL_NAMES.has(name);
}
function displaySkillIdsForCluster(cluster) {
  const equipped = (clusterEquippedIds.get(cluster) ?? []).filter((id) => !isPlaceholderSkillDisplay(id));
  const castObserved = [...clusterCastSkillIds.get(cluster) ?? []].filter(
    (id) => !isPlaceholderSkillDisplay(id)
  );
  const merged = equipped.length > 0 ? [...equipped, ...castObserved.filter((id) => !equipped.includes(id))] : castObserved;
  const name = clusterToName.get(cluster) ?? "";
  const sideOf = sideOfClusterTruth(cluster);
  const evolved = !!name && (sideOf === "my" || sideOf === "enemy") && petEvolutionOriginalNames(sideOf, name).length > 0;
  if (evolved) {
    const out = [...merged];
    for (const id of clusterSkillIds.get(cluster) ?? []) {
      if (out.length >= 7) break;
      if (isPlaceholderSkillDisplay(id)) continue;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }
  return merged;
}
var clusterOwner = /* @__PURE__ */ new Map();
var nameToFormAll = /* @__PURE__ */ new Map();
var traitByNameAll = /* @__PURE__ */ new Map();
var sideNameKey = (side, name) => `${side}|${name}`;
function sideScopedGet(map, side, name) {
  return map.get(sideNameKey(side, name)) ?? map.get(sideNameKey("unknown", name));
}
function uniqueSideForName(name) {
  const key = nameKey(resolvePetName(name));
  if (!key) return "unknown";
  const has = (side) => (side?.rosterNames ?? []).some((n) => !!n && nameKey(resolvePetName(n)) === key);
  const inMy = has(truth.my);
  const inEnemy = has(truth.enemy);
  if (inMy && !inEnemy) return "my";
  if (!inMy && inEnemy) return "enemy";
  return "unknown";
}
function resolveSideForName(side, name) {
  return side !== "unknown" ? side : uniqueSideForName(name);
}
var hpByNameAll = /* @__PURE__ */ new Map();
var roundAssembler = null;
var roundBridgeIssues = /* @__PURE__ */ new Set();
function logRoundBridgeIssue(msg) {
  if (roundBridgeIssues.has(msg)) return;
  roundBridgeIssues.add(msg);
  diagLog("proto-truth", msg);
}
var roundCloseDriver = null;
function registerRoundCloseDriver(fn) {
  roundCloseDriver = fn;
}
function rowToCloseInput(a) {
  if (a.kind === "skill") {
    const m = a.text.match(/【(.+?)】/);
    return { kind: "skill", skillName: m?.[1] ?? null, switchToName: null };
  }
  if (a.kind === "switch") {
    const m = a.text.match(/→\s*(.+?)（换人/);
    return { kind: "switch", skillName: null, switchToName: m?.[1]?.trim() ?? null };
  }
  return { kind: a.kind, skillName: null, switchToName: null };
}
var roundHistory = [];
function getRoundHistory() {
  return [...roundHistory];
}
var lastFaintBySide = { my: "", enemy: "" };
var battleCreaturesSig = "";
var castSeenKeys = /* @__PURE__ */ new Set();
var pendingPerformRows = [];
var castReplayLastAt = /* @__PURE__ */ new Map();
var recentCastIdAt = /* @__PURE__ */ new Map();
var castReplayLogged = false;
var skillById = /* @__PURE__ */ new Map();
var evolutionInferred = /* @__PURE__ */ new Set();
var confToName = /* @__PURE__ */ new Map();
var clusterToName = /* @__PURE__ */ new Map();
var clusterToEntity = /* @__PURE__ */ new Map();
var starterNames = { my: [], enemy: [] };
var seedEpoch = 0;
function getProtocolBattleEpoch() {
  return seedEpoch;
}
var battleCreatures = null;
var activeDynamicSkills = {
  my: { name: "", ids: [] },
  enemy: { name: "", ids: [] }
};
var skillBarByEntity = /* @__PURE__ */ new Map();
var activeCreatureEntity = { my: null, enemy: null };
var visionSevenSkillClaim = null;
var visionSevenFaceLock = null;
var creatureActive = {};
var enemyActiveMissingLogged = false;
var myPlayerId = null;
function getMyPlayerId() {
  return myPlayerId;
}
var petNameAliases = /* @__PURE__ */ new Map();
var evolvedDisplayNames = /* @__PURE__ */ new Map();
var PET_NAME_ALIASES_KEY = "loyshowdown_desktop_assistant.petNameAliases.v2";
try {
  const raw = typeof window !== "undefined" ? window.localStorage?.getItem(PET_NAME_ALIASES_KEY) : null;
  const parsed = raw ? JSON.parse(raw) : null;
  if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed)) {
      if (k.trim() && typeof v === "string" && v.trim()) petNameAliases.set(k, v.trim());
    }
  }
} catch {
}
function resolvePetName(name) {
  if (!name) return name;
  const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, "").trim();
  return petNameAliases.get(clean) ?? clean;
}
function resolvePetNameForSide(name, side) {
  if (!name) return name;
  const clean = name.replace(/[\u200b-\u200d\ufeff ]/g, "").trim();
  if (side === "my" || side === "enemy") {
    const ev = evolvedDisplayNames.get(`${side}|${clean}`);
    if (ev) return ev;
  }
  return resolvePetName(clean);
}
function resolvePetNameForMatch(name) {
  return resolvePetName(name);
}
function petAliasCandidatesFor(canonical) {
  const key = nameKey(canonical);
  const out = /* @__PURE__ */ new Set();
  for (const [oldN, newN] of petNameAliases) {
    if (oldN !== canonical && nameKey(newN) === key) out.add(oldN);
  }
  for (const [oldKey, newN] of evolvedDisplayNames) {
    const oldN = oldKey.slice(oldKey.indexOf("|") + 1);
    if (oldN !== canonical && nameKey(newN) === key) out.add(oldN);
  }
  return [...out];
}
function petEvolutionOriginalNames(side, currentName) {
  const key = nameKey(currentName);
  if (!key) return [];
  const out = /* @__PURE__ */ new Set();
  for (const [oldKey, newN] of evolvedDisplayNames) {
    if (!oldKey.startsWith(`${side}|`)) continue;
    if (nameKey(newN) !== key) continue;
    const oldName = oldKey.slice(oldKey.indexOf("|") + 1);
    if (oldName && oldName !== currentName) out.add(oldName);
  }
  return [...out];
}
function getProtocolEnergyBySide() {
  const my = {};
  const enemy = {};
  for (const [key, en] of energyBySide) {
    const sep = key.indexOf("|");
    const side = key.slice(0, sep);
    const name = key.slice(sep + 1);
    if (side === "my") my[name] = en;
    else if (side === "enemy") enemy[name] = en;
  }
  return { my, enemy };
}
var effectNameOverrides = /* @__PURE__ */ new Map();
var EFFECT_NAME_OVERRIDES_KEY = "loyshowdown_desktop_assistant.effectNameOverrides";
try {
  const raw = typeof window !== "undefined" ? window.localStorage?.getItem(EFFECT_NAME_OVERRIDES_KEY) : null;
  const parsed = raw ? JSON.parse(raw) : null;
  if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) effectNameOverrides.set(Number(k), v.trim());
    }
  }
} catch {
}
function tableEffectName(id) {
  const name = EFFECT_NAMES.get(id)?.name;
  return typeof name === "string" && name.trim() ? name : null;
}
function effectDisplayName(id) {
  return effectNameOverrides.get(id) ?? tableEffectName(id) ?? `\u6548\u679C#${id}`;
}
var activeEffectsByPet = /* @__PURE__ */ new Map();
var protocolBuffPets = [];
var protocolBuffsRaw = "";
var statBuffStacks = /* @__PURE__ */ new Map();
var energyBySide = /* @__PURE__ */ new Map();
function traitFor(pet) {
  const form = nameToFormAll.get(sideNameKey("my", pet)) ?? nameToFormAll.get(sideNameKey("enemy", pet)) ?? "";
  return traitByNameAll.get(`${pet}|${form}`) ?? traitByNameAll.get(pet) ?? null;
}
function entityOfCluster(cluster) {
  if (cluster == null) return null;
  const e = clusterToEntity.get(cluster);
  return typeof e === "number" ? e : null;
}
function getRosterEntityBySlot(side, slot) {
  if (slot < 0 || slot > 5) return null;
  for (const [c, e] of clusterToEntity) {
    const dec = decodeClusterSlot(c);
    if (dec && dec.side === side && dec.slot === slot) return e;
  }
  return null;
}
function getActiveCreatureEntity(side) {
  return activeCreatureEntity[side] ?? null;
}
function getProtocolSkillPoolBySide() {
  const my = [];
  const enemy = [];
  const clusters = /* @__PURE__ */ new Set([...clusterEquippedIds.keys(), ...clusterCastSkillIds.keys()]);
  for (const cluster of clusters) {
    const ids = displaySkillIdsForCluster(cluster);
    const name = clusterToName.get(cluster);
    if (!name || ids.length === 0) continue;
    const side = resolveSideForName(sideOfClusterTruth(cluster), name);
    if (side === "unknown") continue;
    (side === "my" ? my : enemy).push({ cluster, entity: entityOfCluster(cluster), name, ids });
  }
  const applyActiveDynamic = (target, side) => {
    const dyn = activeDynamicSkills[side];
    const activeName = activePetOverride[side] || creatureActive[side]?.name || "";
    if (dyn.ids.length === 0 || !activeName || !dyn.name) return;
    if (nameKey(resolvePetNameForSide(dyn.name, side)) !== nameKey(resolvePetNameForSide(activeName, side))) return;
    const activeEntity = getActiveCreatureEntity(side);
    const hit = target.find(
      (t) => activeEntity != null && t.entity === activeEntity || nameKey(resolvePetNameForSide(t.name, side)) === nameKey(resolvePetNameForSide(activeName, side))
    );
    if (hit) {
      hit.ids = [...dyn.ids];
    } else {
      target.push({ cluster: 0, entity: activeEntity, name: activeName, ids: [...dyn.ids] });
    }
  };
  applyActiveDynamic(my, "my");
  applyActiveDynamic(enemy, "enemy");
  return { my, enemy };
}
function clusterSegmentBase() {
  let low = 0;
  let high = 0;
  for (const c of clusterOwner.keys()) {
    if (c >= 1 && c <= 6) low += 1;
    else if (c >= 401 && c <= 406) high += 1;
  }
  if (low === 0 && high === 0) return null;
  return high > low ? 401 : 1;
}
var rosterSegmentBase = { my: null, enemy: null };
function myClusterBase() {
  let minMine = null;
  for (const [cluster, owner] of clusterOwner) {
    if (sideOfPlayer(owner) === "my" && (minMine === null || cluster < minMine)) {
      minMine = cluster;
    }
  }
  if (minMine != null) return minMine < 400 ? 1 : 401;
  return rosterSegmentBase.my ?? clusterSegmentBase() ?? 1;
}
function sideOfClusterTruth(cluster) {
  const owner = clusterOwner.get(cluster);
  if (owner != null) {
    const s = sideOfPlayer(owner);
    if (s !== "unknown") return s;
  }
  return decodeClusterSlot(cluster)?.side ?? "unknown";
}
function decodeClusterSlot(cluster) {
  const base = myClusterBase();
  const enemyBase = base === 401 ? 1 : 401;
  if (cluster >= base && cluster <= base + 5) return { side: "my", slot: cluster - base };
  if (cluster >= enemyBase && cluster <= enemyBase + 5) return { side: "enemy", slot: cluster - enemyBase };
  return null;
}
var injectFailLogged = /* @__PURE__ */ new Set();
var engineInjector = null;
var engineSnapshotRefresher = null;
function registerEngineSnapshotRefresher(fn) {
  engineSnapshotRefresher = fn;
}
var seenCastKeys = /* @__PURE__ */ new Set();
function getProtocolTruth() {
  return truth;
}
function resetProtocolTruthForNewGame() {
  resetViewModeForNewBattle();
  resetIdentityProbeForNewBattle();
  truth = { ...truth, roundNo: 0, roundActions: [], casts: [], pendingUnattributed: [], speedObservation: null, statStages: { my: [], enemy: [] } };
  statBuffStacks.clear();
  activeEffectsByPet.clear();
  protocolBuffPets = [];
  protocolBuffsRaw = "";
  unmappedEffectLedger.clear();
  lastFaintBySide.my = "";
  lastFaintBySide.enemy = "";
  skillBarByEntity.clear();
  visionSevenSkillClaim = null;
  visionSevenFaceLock = null;
  activeCreatureEntity.my = null;
  activeCreatureEntity.enemy = null;
  activeDynamicSkills.my = { name: "", ids: [] };
  activeDynamicSkills.enemy = { name: "", ids: [] };
  battleCreaturesSig = "";
  evolvedDisplayNames.clear();
  evolutionInferred.clear();
  for (const k of ["magic", "switch", "trait", "skill", "faint", "buff"]) roundBuckets[k] = [];
  if (roundAssembler) {
    try {
      roundAssembler.reset();
    } catch (e) {
      logRoundBridgeIssue(`\u56DE\u5408\u72B6\u6001\u673A\u91CD\u7F6E\u5931\u8D25\uFF1A${String(e)}`);
    }
  }
  for (const key of [...actionSeen]) {
    if (!key.startsWith("mg:")) actionSeen.delete(key);
  }
  castSeenKeys.clear();
  seenCastKeys.clear();
  resetBannerEvidence();
  pendingPerformRows.length = 0;
  castReplayLastAt.clear();
  recentCastIdAt.clear();
  castReplayLogged = false;
  lastCastPetBySide.my = void 0;
  lastCastPetBySide.enemy = void 0;
  clusterToName.clear();
  clusterToEntity.clear();
  battleCreatures = null;
  delete creatureActive.my;
  delete creatureActive.enemy;
  enemyActiveMissingLogged = false;
  starterNames = { my: [], enemy: [] };
  engineSlotMap = { my: null, enemy: null };
  diagLog("proto-truth", "\u65B0\u5BF9\u5C40\u771F\u76F8\u91CD\u7F6E\uFF080x3bc\uFF09\u21D2 \u56DE\u5408\u5F52 0 / \u52A8\u4F5C\u6876 / \u65BD\u6CD5 / \u6362\u4EBA\u89C2\u5BDF / \u7C07\u540D\u6620\u5C04\u6E05\u7A7A");
}
if (typeof window !== "undefined") {
  void (async () => {
    const { listen: listen2 } = await Promise.resolve().then(() => (init_tauri_event(), tauri_event_exports));
    await listen2("loy:protocol:new-game", () => {
      resetProtocolTruthForNewGame();
    });
  })().catch(() => {
  });
}
function creatureIdentityName(c) {
  if (!c) return "";
  const confId = typeof c.confId === "number" ? c.confId : 0;
  if (confId > 0) {
    const fromConf = confToName.get(confId);
    if (fromConf) return fromConf;
  }
  return (c.petName ?? "").trim();
}
function getProtocolLineupNames(side) {
  const t = side === "my" ? truth.my : truth.enemy;
  const roster = t?.rosterNames ?? [];
  const starter = side === "my" ? starterNames.my : starterNames.enemy;
  const wl = side === "my" ? getRecognitionWhitelist().my : getRecognitionWhitelist().enemy;
  const fromSeam = (wl ?? []).map((pair) => pair[0]).filter(Boolean);
  const out = [];
  const creatures = side === "my" ? battleCreatures?.my : battleCreatures?.enemy;
  const starterKeySet = new Set(
    starter.map((n) => n ? nameKey(resolvePetNameForSide(n, side)) : "").filter(Boolean)
  );
  const creatureNameKeys = (creatures ?? []).flatMap((c) => [
    nameKey(resolvePetNameForSide(creatureIdentityName(c).trim(), side)),
    nameKey(resolvePetNameForSide((c?.name ?? "").trim(), side))
  ]).filter(Boolean);
  const creaturesTrusted = starterKeySet.size === 0 || creatureNameKeys.some((k) => starterKeySet.has(k));
  if (!creaturesTrusted && creatureNameKeys.length > 0) {
    diagLog(
      "proto-truth",
      `creature \u540D\u5355\u4E22\u5F03\uFF08${side}\uFF09\uFF1A\u4E0E 0x3bc \u540D\u5355\u96F6\u4EA4\u96C6\uFF08\u7F13\u5B58=\u3010${(creatures ?? []).map((c) => creatureIdentityName(c) || c?.name || "").filter(Boolean).slice(0, 6).join("\u3001")}\u3011\uFF09\u2014\u2014\u7591\u4E0A\u4E00\u5C40\u6B8B\u7559`
    );
  }
  const activeSlotNow = t?.activeSlot ?? creatureActive[side]?.slot ?? -1;
  for (let i = 0; i < 6; i += 1) {
    const species = resolvePetNameForSide(roster[i] ?? "", side).trim();
    const speciesWeak = t?.rosterFromStarter?.[i] === true;
    const creatureSpecies = creaturesTrusted ? resolvePetNameForSide(creatureIdentityName(creatures?.[i]) ?? "", side).trim() : "";
    const creatureNick = creaturesTrusted ? resolvePetNameForSide(creatures?.[i]?.name ?? "", side).trim() : "";
    const nick = resolvePetNameForSide(starter[i] ?? "", side).trim();
    const preferCreature = i === activeSlotNow && creatureSpecies !== "";
    out.push(
      (preferCreature ? creatureSpecies : speciesWeak ? "" : species) || creatureSpecies || creatureNick || species || nick
    );
  }
  if (out.every((n) => !n)) return fromSeam;
  for (let i = 0; i < 6 && i < fromSeam.length; i += 1) {
    if (!out[i]) out[i] = fromSeam[i];
  }
  return out;
}
function attributeByCatalog(skillId, isTrait, traitName, rosterSides, index2) {
  const tKey = traitName ? nameKey(traitName) : "";
  const candidates = [];
  for (const rs of rosterSides) {
    for (const nm of rs.names) {
      if (!nm) continue;
      const entry = index2.get(nameKey(nm));
      if (!entry) continue;
      const hit = isTrait ? tKey !== "" && [...entry.traitNames].some((t) => t === tKey || t.includes(tKey) || tKey.includes(t)) : entry.skillIds.has(skillId);
      if (hit) candidates.push({ side: rs.side, pet: nm });
    }
  }
  if (candidates.length === 0) {
    return { side: "unknown", pet: "", candidates: 0, crossSide: false };
  }
  const sides = new Set(candidates.map((c) => c.side));
  if (sides.size > 1) {
    return { side: "unknown", pet: "", candidates: candidates.length, crossSide: true };
  }
  const side = [...sides][0];
  const pets = [...new Set(candidates.filter((c) => c.side === side).map((c) => c.pet))];
  return { side, pet: pets.length === 1 ? pets[0] : "", candidates: candidates.length, crossSide: false };
}
function sideOfPlayer(pid) {
  if (myPlayerId === null) return "unknown";
  return pid === myPlayerId ? "my" : "enemy";
}
function nameKey(n) {
  return n.replace(/[​-‍﻿]/g, "").replace(/（.*）$/, "").replace(/\s+/g, "").trim();
}

// src/lib/assistantAutoPoller.ts
init_tauri_event();

// src/lib/selectionUiDetector.ts
var CANDIDATE_BUTTONS = [
  { mode: "replace", ids: { battle: "replace_button", battle_7skills: "battle7_replace_button" } },
  { mode: "skill", ids: { battle: "Skill_button", battle_7skills: "battle7_Skill_button" } },
  {
    mode: "backpack",
    ids: {
      battle: "Backpack(Resonant_Magic)_button",
      battle_7skills: "battle7_Backpack(Resonant_Magic)_button"
    }
  }
];
var REFERENCE_BUTTONS = [
  { ids: { battle: "escape_button", battle_7skills: "battle7_escape_button" } }
];
var AVATAR_MATERIAL_PATTERN = /avatar/i;
var STATE_MATERIAL_PATTERNS = [
  { mode: "replace", pattern: /jini_to_be_deployed/i },
  { mode: "backpack", pattern: /resonant_magic/i },
  // skill 面板（默认聚能+4/7技界面）无②a素材——只判定不采集。
  { mode: "skill", pattern: null }
];
var SELECTION_CONFIRM_N = 2;
var SELECTION_STEADY_INTERVAL_MS = 8e3;
var ratioRect = (r) => ({
  left: r.ratio.left_ratio,
  top: r.ratio.top_ratio,
  width: r.ratio.width_ratio,
  height: r.ratio.height_ratio,
  rotation: r.ratio.rotation ?? 0
});
function buttonSampleList(regions, scene) {
  const byId = (id) => regions.find((r) => r.id === id && r.scene === scene);
  const items = [];
  let candidateCount = 0;
  for (const c of CANDIDATE_BUTTONS) {
    const r = byId(c.ids[scene]);
    if (r) {
      items.push({ id: r.id, rect: ratioRect(r) });
      candidateCount += 1;
    }
  }
  if (candidateCount === 0) return null;
  for (const ref of REFERENCE_BUTTONS) {
    const r = byId(ref.ids[scene]);
    if (r) items.push({ id: r.id, rect: ratioRect(r) });
  }
  return { candidateCount, items };
}
function avatarMaterialList(regions, scene) {
  return regions.filter((r) => r.scene === scene && AVATAR_MATERIAL_PATTERN.test(r.id)).map((r) => ({ id: r.id, rect: ratioRect(r) }));
}
function stateMaterialList(regions, scene, mode) {
  const pat = STATE_MATERIAL_PATTERNS.find((p) => p.mode === mode)?.pattern;
  if (!pat) return [];
  return regions.filter((r) => r.scene === scene && pat.test(r.id) && !/button/i.test(r.id)).map((r) => ({ id: r.id, rect: ratioRect(r) }));
}
function captureSceneSegment(scene) {
  return scene;
}
var SelectionUiTracker = class {
  confirmed = null;
  pending = null;
  pendingCount = 0;
  lastStateCaptureAt = 0;
  lastAvatarCaptureAt = 0;
  lastAvatarScene = null;
  missingLogged = false;
  failState = "";
  // 显式字段赋值（非 constructor 参数属性）：Node 原生 strip-only 不支持参数属性，
  // 本模块须保持零运行时依赖可被 web-app tests 直载。
  deps;
  constructor(deps) {
    this.deps = deps;
  }
  get currentMode() {
    return this.confirmed;
  }
  reset() {
    this.confirmed = null;
    this.pending = null;
    this.pendingCount = 0;
    this.lastStateCaptureAt = 0;
    this.lastAvatarCaptureAt = 0;
    this.lastAvatarScene = null;
    this.missingLogged = false;
    this.failState = "";
  }
  /** 主入口：首发/战斗族帧皆可调（按钮判定仅战斗族；②a素材采集全场景）。 */
  async trackFrame(processName, scene, regions) {
    if (scene === "battle" || scene === "battle_7skills") {
      await this.trackButtonsAndState(processName, scene, regions);
    }
    this.captureAvatars(processName, scene, regions);
  }
  /** ③按钮亮态判定 + ②a 状态驱动素材（换人卡/共鸣魔法）。 */
  async trackButtonsAndState(processName, scene, regions) {
    try {
      const sample = buttonSampleList(regions, scene);
      if (!sample) {
        if (!this.missingLogged) {
          this.missingLogged = true;
          this.deps.log(`[\u5F85\u9009] \u573A\u666F ${scene} \u65E0\u6309\u94AE\u6807\u5B9A\u533A\u57DF\uFF0C\u8DF3\u8FC7\u6309\u94AE\u6001\u68C0\u6D4B`);
        }
        return;
      }
      this.missingLogged = false;
      const res = await this.deps.sampleButtons({
        processName,
        rects: sample.items.map((i) => i.rect),
        ids: sample.items.map((i) => i.id),
        candidateCount: sample.candidateCount
      });
      const activeIdx = res.activeIndex;
      const presentCandidates = CANDIDATE_BUTTONS.filter(
        (c) => sample.items.some((i) => i.id === c.ids[scene])
      );
      const raw = activeIdx != null && activeIdx < presentCandidates.length ? presentCandidates[activeIdx]?.mode ?? null : null;
      this.confirmAndCaptureState(raw, res, processName, scene, regions);
    } catch (e) {
      const state2 = String(e);
      if (state2 !== this.failState) {
        this.failState = state2;
        this.deps.log(`[\u5F85\u9009] \u6309\u94AE\u6001\u91C7\u6837\u5931\u8D25\uFF08\u786E\u8BA4\u6001\u4FDD\u6301 ${this.confirmed ?? "\u65E0"}\uFF09\uFF1A${state2}`);
      }
    }
  }
  /** 连续确认 → 翻转 + 状态驱动素材边沿/驻留采集。 */
  confirmAndCaptureState(raw, res, processName, scene, regions) {
    this.failState = "";
    if (raw !== this.pending) {
      this.pending = raw;
      this.pendingCount = 1;
    } else {
      this.pendingCount += 1;
    }
    if (this.pendingCount < SELECTION_CONFIRM_N) return;
    const prev = this.confirmed;
    if (raw !== prev) {
      this.confirmed = raw;
      const lumas = res.buttons.map((b) => {
        const center = b.centerMeanLuma != null && b.centerWhiteFrac != null ? `\u5FC3${b.centerMeanLuma.toFixed(0)}/${b.centerWhiteFrac.toFixed(2)}` : `\u5168${b.meanLuma.toFixed(0)}`;
        return `${b.id}=${center}`;
      }).join(" ");
      this.deps.log(`[\u5F85\u9009] \u9762\u677F\u6001 ${prev ?? "\u65E0"} \u2192 ${raw ?? "\u65E0"}\uFF08${lumas}\uFF0C${res.tookMs}ms\uFF09`);
    }
    if (raw == null) return;
    this.captureStateMaterial(processName, scene, regions, raw, prev);
  }
  /** ②a 状态驱动素材采集：边沿必采 + 驻留节流（skill 无素材模式恒空）。 */
  captureStateMaterial(processName, scene, regions, mode, prev) {
    const list = stateMaterialList(regions, scene, mode);
    if (list.length === 0) return;
    const now = this.deps.now();
    const isEdge = prev !== mode;
    if (!isEdge && now - this.lastStateCaptureAt < SELECTION_STEADY_INTERVAL_MS) return;
    this.lastStateCaptureAt = now;
    const seg = captureSceneSegment(scene);
    this.deps.captureRegions({
      processName,
      rects: list.map((i) => i.rect),
      ids: list.map((i) => i.id),
      scene: seg
    }).then((r) => {
      if (r.count > 0) {
        this.deps.log(`[\u7D20\u6750] ${seg}/${mode} \u91C7\u96C6 ${r.count} \u5F20\uFF08${list.map((i) => i.id).join(",")}\uFF09`);
      }
    }).catch((e) => this.deps.log(`[\u7D20\u6750] \u91C7\u96C6\u5931\u8D25\uFF1A${String(e)}`));
  }
  /** ②a 场景驱动素材采集（小头像族）：场景切换边沿必采 + 驻留节流。 */
  captureAvatars(processName, scene, regions) {
    const now = this.deps.now();
    const isEdge = scene !== this.lastAvatarScene;
    if (!isEdge && now - this.lastAvatarCaptureAt < SELECTION_STEADY_INTERVAL_MS) return;
    const list = avatarMaterialList(regions, scene);
    if (list.length === 0) return;
    this.lastAvatarScene = scene;
    this.lastAvatarCaptureAt = now;
    const seg = captureSceneSegment(scene);
    this.deps.captureRegions({
      processName,
      rects: list.map((i) => i.rect),
      ids: list.map((i) => i.id),
      scene: seg
    }).then((r) => {
      if (r.count > 0) {
        this.deps.log(`[\u7D20\u6750] ${seg}/avatar \u91C7\u96C6 ${r.count} \u5F20`);
      }
    }).catch((e) => this.deps.log(`[\u7D20\u6750] \u91C7\u96C6\u5931\u8D25\uFF1A${String(e)}`));
  }
};

// src/lib/assistantSelectionTracker.ts
function createDesktopSelectionTracker(logTag = "selection") {
  return new SelectionUiTracker({
    sampleButtons: async ({ processName, rects, ids, candidateCount }) => invoke("sample_button_states", {
      processName,
      regions: rects,
      ids,
      candidateCount
    }),
    captureRegions: async ({ processName, rects, ids, scene }) => {
      const r = await captureWindowRegions(processName, rects, { ids, scene });
      return { count: r.regions.length };
    },
    now: () => Date.now(),
    log: (msg) => diagLog(logTag, msg)
  });
}

// src/lib/assistantStarterInspect.ts
init_tauri_event();

// src/lib/assistantLineupFlow.ts
init_tauri_event();

// src/lib/visionNameGate.ts
var INVISIBLE_RE = /[\u200b-\u200d\ufeff ]/g;
var keyOf = (raw) => (raw ?? "").replace(INVISIBLE_RE, "").trim();
function registerVisionNameKey(fn) {
  keyOf = fn;
}

// src/lib/regionCalibration.ts
var FAMILY_TRUE_ASPECT = {
  "pc_1.33": 4 / 3,
  "pc_1.60": 1.6,
  "pc_1.77": 1360 / 768,
  "pc_1.78": 16 / 9,
  "pc_2.37": 64 / 27,
  "pc_2.39": 43 / 18,
  "mobile_2.17": 2340 / 1080,
  "mobile_2.33": 2670 / 1200
};

// src/lib/recognitionPreview.ts
var AVATAR_MATCH_MIN_CONFIDENCE = 0.75;
var AVATAR_MATCH_MAX_DISTANCE = Math.round((1 - AVATAR_MATCH_MIN_CONFIDENCE) * 64);

// smoke_9a_stubs/assistantBattleMirror.mjs
function setImportedSkillsByPet() {
}
function setImportedIvTextByPet() {
}
function battleStepBoth() {
  throw new Error("no wasm in smoke");
}
function battleResolveSwitch() {
  throw new Error("no wasm in smoke");
}
function battleResolveSkillReselect() {
  throw new Error("no wasm in smoke");
}
function battleResolveEvolution() {
  throw new Error("no wasm in smoke");
}
function normalizeTradToSimp(text) {
  return text;
}
function pushMirrorNow() {
}
function adoptEngineSnapshot() {
}
function replaceRuntimeSkill() {
  return null;
}

// src/lib/battleFieldRecognition.ts
registerVisionNameKey((raw) => normalizeTradToSimp(raw ?? "").trim());
var petNameAliasProvider = null;
function registerPetNameAliasProvider(p) {
  petNameAliasProvider = p;
}

// src/lib/catalogNameIndex.ts
function catalogNameKey(name) {
  return normalizeTradToSimp(name).trim();
}
function buildCatalogNameIndex(catalog) {
  const byName = /* @__PURE__ */ new Map();
  for (const f of catalog) {
    for (const form of f.forms) {
      const fname = form.formName?.trim() ?? "";
      const isMain = form.formId === f.mainForm.formId;
      byName.set(catalogNameKey(isMain || !fname ? f.name : `${f.name}\uFF08${fname}\uFF09`), { family: f, form });
    }
  }
  return byName;
}

// smoke_10b_stubs/web_extra.mjs
function loadTeams() {
  return [];
}
function createTurnRecorder(_opts) {
  return {
    reset() {
    },
    setBaseline() {
    },
    record() {
    },
    toTurns() {
      return [];
    }
  };
}

// src/lib/sceneVoter.ts
var SCENE_VOTER_WINDOW = 5;
var SCENE_VOTER_THRESHOLD = 3;
var SceneVoter = class {
  windowSize = SCENE_VOTER_WINDOW;
  threshold = SCENE_VOTER_THRESHOLD;
  /** 最近 windowSize 帧的识别值（FIFO）。 */
  window = [];
  /** 上一次对外输出的稳定值（用于检测「变化时才输出」；亦即 currentStable）。 */
  lastEmitted = null;
  /** 当前稳定场景值（实时性 v2：场景内刷新路径的 sceneOverride 来源）。 */
  get currentStable() {
    return this.lastEmitted;
  }
  /**
   * 记录一帧识别值。
   *
   * 若该帧使某个值达成稳定多数，且该稳定值不同于上次输出，
   * 返回该稳定值（即一次「场景切换」事件）；否则返回 null。
   */
  record(value) {
    this.window.push(value);
    while (this.window.length > this.windowSize) this.window.shift();
    const counts = /* @__PURE__ */ new Map();
    for (const v of this.window) counts.set(v, (counts.get(v) ?? 0) + 1);
    let top = null;
    for (const [value2, count] of counts) {
      if (top === null || count > top.count) top = { value: value2, count };
    }
    if (top === null) return null;
    let second = null;
    for (const [value2, count] of counts) {
      if (value2 === top.value) continue;
      if (second === null || count > second) second = count;
    }
    const isStable = top.count >= this.threshold && (second === null || top.count > second);
    if (isStable && top.value !== this.lastEmitted) {
      this.lastEmitted = top.value;
      return top.value;
    }
    return null;
  }
  /** 清空投票窗口（新对局开始 / 手动复位）。 */
  reset() {
    this.window = [];
    this.lastEmitted = null;
  }
  /**
   * 只清投票窗口、**保留** [currentStable]（新对局边界专用，2026-09-18）。
   *
   * 新局边界（识别到首发页）需要丢掉上一局的票（防残留 `battle_*` 多数派污染本局），
   * 但**不能**顺带清 `lastEmitted`——清了就等于「本场景从未输出过」，驻留首发页时窗口重新
   * 累积到 threshold 会**再次**输出 `lineup_selection` ⇒ 首发面板每 3 轮重推一次
   * （用户实测「首发的窗口…然后又出现了2次」）。保留后，驻留期间 `top === lastEmitted`
   * 恒成立，不再重复输出；真跨局回到首发页（`lastEmitted === 'battle_result'`）时仍正常输出。
   */
  resetWindow() {
    this.window = [];
  }
};

// src/lib/assistantBattleSession.ts
function emptySessionData() {
  return {
    startedAt: 0,
    endedAt: null,
    myPlayerName: "",
    enemyPlayerName: "",
    myScore: "",
    enemyScore: "",
    myTeamName: "",
    enemyTeamName: "",
    turns: [],
    currentTurn: 0,
    myRandomSlots: [],
    enemyHasRandom: false,
    starterCalibrated: false
  };
}
var AssistantBattleSession = class {
  phase = "idle";
  data = emptySessionData();
  /** 我方精灵映射（首发界面建立，供横幅解析反查精灵）。 */
  myPets = [];
  /** 敌方精灵映射。 */
  enemyPets = [];
  /** 战斗横幅事件流（按发生顺序累积，供浮窗展示）。 */
  bannerEvents = [];
  /** ENDED 写历史回调（注入式 sink；桌面调用方接 battleRecordStore，测试注入 spy）。 */
  onFinished;
  /**
   * 名字归一化（注入式；默认恒等）。
   *
   * 美术字体渲染出的繁体字形会被 OCR 原样输出（真机实证：结算「無敵戰神DQ」），
   * 而本会话持有的是简体玩家名，严格 `===` 会静默落 draw。归一化实现由调用方注入
   * （桌面 = Rust 单一真相源经 WASM 下发的 normalizeTradToSimp），本模块保持
   * **纯逻辑零外部依赖**、可 node 冒烟。
   */
  normalizeName;
  /** 上一帧已记录的横幅原始文本快照（同一横幅连续帧不重复累积，Android 2026-08-28 修复）。 */
  lastBannerRaw = /* @__PURE__ */ new Set();
  /** V59：协议回合数观测（0x132c rounds；finish 取 max(turns, 此值)——权威回合口径）。 */
  protocolRounds = 0;
  constructor(opts) {
    this.onFinished = opts?.onFinished ?? null;
    this.normalizeName = opts?.normalizeName ?? ((name) => name);
  }
  /** 是否已在对局中（STARTER_SELECT / BATTLE / RESULT；对局中抑制信号，9B 消费）。 */
  get inBattle() {
    return this.phase === "starter_select" || this.phase === "battle" || this.phase === "result";
  }
  /**
   * 场景驱动流转（每次投票产出稳定场景后调用；Android onSceneDetected 全语义移植）。
   *
   * @param sceneType starter_select / battle_4skills / battle_7skills / battle_result / unknown
   */
  onSceneDetected(sceneType) {
    if (sceneType === "starter_select") {
      if (this.phase !== "starter_select" && this.phase !== "battle" && this.phase !== "result") {
        this.phase = "starter_select";
        this.data = { ...emptySessionData(), startedAt: Date.now() };
        this.myPets = [];
        this.enemyPets = [];
        this.bannerEvents = [];
        this.lastBannerRaw = /* @__PURE__ */ new Set();
        this.protocolRounds = 0;
      }
      return;
    }
    if (sceneType === "battle_4skills" || sceneType === "battle_7skills") {
      if (this.phase === "starter_select") {
        this.phase = "battle";
        return;
      }
      if (this.phase === "idle" || this.phase === "ended") {
        this.data = { ...emptySessionData(), startedAt: Date.now() };
        this.myPets = [];
        this.enemyPets = [];
        this.bannerEvents = [];
        this.lastBannerRaw = /* @__PURE__ */ new Set();
        this.protocolRounds = 0;
        this.phase = "battle";
      }
      return;
    }
    if (sceneType === "battle_result") {
      if (this.phase === "battle") {
        this.phase = "result";
      }
    }
  }
  // ── V57（2026-10-03 断点收口）：会话生命周期协议驱动化 ──────────────────────
  // 根因（三局实锤 + 断点围剿批留痕钉死）：inBattle 唯一置位路径 = 视觉场景判定
  // onSceneDetected('starter_select')；分辨率标定失配（如 1024×768）时场景判定恒失败
  // ⇒ 会话恒 idle ⇒ 结算帧被丢 / 每局兜底 draw / 对局中抑制链全死——而战斗卡走协议
  // 引擎镜像照常渲染（「看起来在工作」掩盖了生命周期瘫痪）。
  // 修法 = 协议信号共写同一状态机（先到先迁移；守卫与视觉路径同款防重入语义，
  // 两源互不打断）。返回是否发生了迁移（调用方仅据此留痕，防逐回合刷日志）。
  /**
   * 协议开局信号（`0x3bc` 首发名单事件；Rust 侧已做跨局内容去重 + 新钥重置）。
   * 语义同 `onSceneDetected('starter_select')`：新对局重置；已在首发/对局/结算中
   * 不重置（防对局中 3bc 重复推送打断）。
   */
  onProtocolStarter() {
    if (this.phase === "starter_select" || this.phase === "battle" || this.phase === "result") {
      return false;
    }
    this.phase = "starter_select";
    this.data = { ...emptySessionData(), startedAt: Date.now() };
    this.myPets = [];
    this.enemyPets = [];
    this.bannerEvents = [];
    this.lastBannerRaw = /* @__PURE__ */ new Set();
    this.protocolRounds = 0;
    return true;
  }
  /**
   * 协议回合推进（`0x131a` 回合观测事件）。语义同 battle 场景迁移：
   * starter_select → battle；idle/ended → battle（新对局重置累计数据）。
   */
  onProtocolTurn() {
    if (this.phase === "battle") return false;
    if (this.phase === "idle" || this.phase === "ended") {
      this.data = { ...emptySessionData(), startedAt: Date.now() };
      this.myPets = [];
      this.enemyPets = [];
      this.bannerEvents = [];
      this.lastBannerRaw = /* @__PURE__ */ new Set();
      this.protocolRounds = 0;
    }
    this.phase = "battle";
    return true;
  }
  /** V59：记录协议回合数（0x132c rounds）。新对局清零见四处新局分支与 reset()
   *  （protocolRounds 是类字段、不在 emptySessionData 内，必须随分支显式清——
   *  24h 审查实证：漏清致第 2 局起 totalTurns 被上一局单调 max 污染落库）。
   *  本方法持 max 仅防同局结算重放，不承担跨局隔离。 */
  recordProtocolRounds(rounds) {
    if (rounds > this.protocolRounds) this.protocolRounds = rounds;
  }
  /**
   * 结算胜负判定（Android onResultScene 全语义移植）。
   *
   * 胜负只能通过名字匹配：结算界面呈现的名字 与 首发记录的 myPlayerName /
   * enemyPlayerName 匹配；未识别到 / 均不匹配 → "draw"。
   *
   * 两侧同时经 normalizeName 归一化后比对：OCR 按字形输出繁体（「無敵戰神DQ」）
   * 而记录名是简体，严格比对会静默落 draw（游戏无平局 = 判定失败）。
   */
  onResultScene(winnerName) {
    if (winnerName != null && winnerName !== "") {
      const winner = this.normalizeName(winnerName);
      if (this.data.myPlayerName !== "" && winner === this.normalizeName(this.data.myPlayerName)) {
        return "win";
      }
      if (this.data.enemyPlayerName !== "" && winner === this.normalizeName(this.data.enemyPlayerName)) {
        return "loss";
      }
    }
    return "draw";
  }
  /** 累积回合事件（events 为一回合的事件列表；ENDED 写历史时作为 turns 落库）。 */
  recordTurn(events2) {
    if (events2.length === 0) return;
    this.data = { ...this.data, turns: [...this.data.turns, events2] };
  }
  /** 更新我方玩家名（首发玩家名区域识别填充）。 */
  updateMyPlayerName(name) {
    this.data = { ...this.data, myPlayerName: name };
  }
  /** 更新敌方玩家名。 */
  updateEnemyPlayerName(name) {
    this.data = { ...this.data, enemyPlayerName: name };
  }
  /** 更新我方分数（非空才覆盖，防识别抖动清空；不参与胜负判定，仅展示）。 */
  updateMyScore(score) {
    if (score.trim() === "" || score === this.data.myScore) return;
    this.data = { ...this.data, myScore: score };
  }
  /** 更新敌方分数（语义同 updateMyScore）。 */
  updateEnemyScore(score) {
    if (score.trim() === "" || score === this.data.enemyScore) return;
    this.data = { ...this.data, enemyScore: score };
  }
  /** 更新我方随机精灵配置。 */
  updateMyRandomSlots(slots) {
    this.data = { ...this.data, myRandomSlots: slots };
  }
  /** 更新敌方随机标记（批10B-3① 起证据源 = 首发链 random_mark 问号角标像素探针；
   * battle 场景 indicator OCR 不可读不作置位源）。 */
  updateEnemyHasRandom(hasRandom) {
    this.data = { ...this.data, enemyHasRandom: hasRandom };
  }
  /** 标记首发已按场上头像识别校准（幂等；新对局重置后可再次校准）。 */
  markStarterCalibrated() {
    if (this.data.starterCalibrated) return false;
    this.data = { ...this.data, starterCalibrated: true };
    return true;
  }
  /**
   * 回合边界回调：引擎 turn 镜像到 data.currentTurn（单一真相源镜像，不参与推进判定）。
   */
  onTurnBoundary(turn) {
    this.data = { ...this.data, currentTurn: turn };
  }
  /** 更新首发精灵映射（重置横幅事件流与去重快照，Android 同语义）。 */
  updateLineupPets(myPets, enemyPets) {
    this.myPets = myPets;
    this.enemyPets = enemyPets;
    this.bannerEvents = [];
    this.lastBannerRaw = /* @__PURE__ */ new Set();
  }
  /**
   * 累积战斗横幅事件（按发生顺序追加；去重：当帧所有事件 raw 与上一帧相同时跳过）。
   * 事件形状由调用方定义（桌面 = BattleBannerEvent），本模块按 raw 串去重。
   */
  recordBannerEvents(events2) {
    if (events2.length === 0) return;
    const currentRaw = new Set(events2.map((e) => e.raw));
    if (setEquals(currentRaw, this.lastBannerRaw)) return;
    this.lastBannerRaw = currentRaw;
    this.bannerEvents = [...this.bannerEvents, ...events2];
  }
  /**
   * 结束对局并写历史（RESULT 判定完成 / 手动结束兜底）。
   *
   * 已 ENDED 时幂等返回 null；否则置 ENDED、组记录草稿并交注入回调落库
   * （写历史失败不抛异常——调用方自行兜底，对局数据不阻断悬浮助手使用）。
   *
   * @returns 记录草稿（调用方可再消费；无回调时也返回草稿）
   */
  finish(result) {
    if (this.phase === "ended") return null;
    const endedAt = Date.now();
    this.data = { ...this.data, endedAt };
    this.phase = "ended";
    const record = {
      result,
      // V59：协议回合数（0x132c rounds，用户金标准）优先于视觉/横幅 turns——
      // 视觉链缺失时 turns 恒空（实锤 17 回合照常推进却落库回合 0）。
      totalTurns: Math.max(this.data.turns.length, this.protocolRounds),
      startedAt: this.data.startedAt,
      endedAt,
      myPlayerName: this.data.myPlayerName,
      enemyPlayerName: this.data.enemyPlayerName,
      myTeamName: this.data.myTeamName,
      enemyTeamName: this.data.enemyTeamName,
      myScore: this.data.myScore,
      enemyScore: this.data.enemyScore,
      turns: this.data.turns,
      myRandomSlots: this.data.myRandomSlots,
      enemyHasRandom: this.data.enemyHasRandom
    };
    try {
      this.onFinished?.(record);
    } catch {
    }
    return record;
  }
  /** 重置会话（新对局 / 手动放弃当前对局）。 */
  reset() {
    this.phase = "idle";
    this.data = emptySessionData();
    this.myPets = [];
    this.enemyPets = [];
    this.bannerEvents = [];
    this.lastBannerRaw = /* @__PURE__ */ new Set();
    this.protocolRounds = 0;
  }
};
function setEquals(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

// smoke_9a_stubs/teamToWasm.mjs
function toWasmPetForm() {
  return {};
}

// src/lib/assistantTeamImport.ts
var importedPets = null;
var importedTeamName = null;
var importedEpoch = 0;
function publishImportedSkills(pets) {
  const out = {};
  for (const p of pets ?? []) {
    if (!p) continue;
    const name = typeof p.name === "string" ? p.name : "";
    const skills = Array.isArray(p.skills) ? p.skills : [];
    if (!name || skills.length === 0) continue;
    const faces = [];
    for (const s of skills) {
      const nm = typeof s.name === "string" ? s.name : "";
      if (!nm || nm === "\u649E\u51FB") continue;
      faces.push({
        name: nm,
        type: typeof s.type === "string" ? s.type : "",
        power: typeof s.power === "number" ? s.power : 0,
        energyCost: typeof s.energy_cost === "number" ? s.energy_cost : typeof s.energyCost === "number" ? s.energyCost : 0
      });
    }
    if (faces.length > 0) out[name] = faces;
  }
  setImportedSkillsByPet(out);
}
async function convertTeam(team) {
  const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
  const byId = new Map(catalog.map((f) => [f.id, f]));
  const skillMap = new Map(skillList.map((s) => [s.id, s]));
  const out = [];
  const ivTextByName = {};
  const ivLabels = [
    ["hp", "\u751F\u547D"],
    ["attack", "\u7269\u653B"],
    ["magicAttack", "\u9B54\u653B"],
    ["defense", "\u7269\u9632"],
    ["magicDefense", "\u9B54\u9632"],
    ["speed", "\u901F\u5EA6"]
  ];
  let failed = 0;
  let slotNo = 0;
  for (const slot of team.slots) {
    slotNo += 1;
    const pet = slot.pet;
    if (!pet || slot.slotType === "random") {
      out.push(null);
      continue;
    }
    const family = byId.get(pet.familyId);
    const form = family ? family.forms.find((f) => f.formId === pet.formId) ?? family.mainForm : null;
    if (!form) {
      failed += 1;
      out.push(null);
      continue;
    }
    if (pet.ivs) {
      const parts = ivLabels.map(([k, label]) => {
        const v = pet.ivs?.[k];
        return typeof v === "number" && v > 0 ? `${label}${Math.round(v)}` : null;
      }).filter((x) => Boolean(x));
      if (parts.length > 0) ivTextByName[form.petName] = parts.join(" ");
    }
    out.push(
      toWasmPetForm(
        form,
        pet.nature,
        skillMap,
        pet.ivs,
        pet.bloodline,
        pet.skills,
        pet.ballType,
        // 2026-10-19（化茧/萌化缺失根因）：退化链源必须随配置带入，否则引擎
        // devolution_chain=null ⇒ moe_cap=0 ⇒ 化茧/赤子之心萌化永远不触发。
        family?.forms ?? []
      )
    );
    diagLog(
      "team-import",
      `\u5E26\u5165\u69FD${slotNo} ${form.petName}\uFF1A\u6027\u683C=${pet.nature ?? "\u672A\u8BBE\u7F6E"} \u4E2A\u4F53=${pet.ivs ? JSON.stringify(pet.ivs) : "\u672A\u8BBE\u7F6E(\u6309\u6EE160)"} \u6280\u80FD=${pet.skills?.length ?? 0} \u8840\u8109=${pet.bloodline ?? "\u65E0"} \u5495\u565C\u7403=${pet.ballType ?? "\u65E0"}`
    );
  }
  if (failed > 0) {
    diagLog("team-import", `\u961F\u4F0D\u300C${team.name}\u300D\u8F6C\u6362\u5931\u8D25\u69FD\u4F4D n=${failed}\uFF08\u56FE\u9274\u672A\u547D\u4E2D\uFF09`);
  }
  setImportedIvTextByPet(ivTextByName);
  return out;
}
var LAST_TEAM_KEY = "assistant.lastAutoImportedTeamId";
var lastTrySig = "";
function normName(n) {
  return normalizeTradToSimp(resolvePetNameForMatch(n)).replace(/[\u200b-\u200d\ufeff\s]/g, "").trim();
}
async function tryAutoImportTeam(myNames, source) {
  try {
    const rosterSet = new Set(myNames.map((n) => n ? normName(n) : "").filter(Boolean));
    const sig = `${source}|${[...rosterSet].sort().join(",")}`;
    if (sig === lastTrySig) return null;
    lastTrySig = sig;
    if (importedPets !== null) {
      diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u8DF3\u8FC7\uFF08\u5DF2\u6709\u5E26\u5165\u300C${importedTeamName ?? "-"}\u300D\xB7 ${source}\uFF09\u2014\u2014\u81EA\u52A8\u4EE3\u5165\u6C38\u4E0D\u52A3\u4E8E\u73B0\u72B6`);
      return null;
    }
    if (rosterSet.size < 6) {
      diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u7B49\u5F85\uFF1A\u540D\u5355\u4EC5 ${rosterSet.size}/6\uFF08${source}\uFF09\u2014\u2014\u540D\u5355\u9F50\u5907/\u786E\u8BA4\u56DE\u6CE8\u540E\u518D\u8BD5`);
      return null;
    }
    let teams = [];
    try {
      teams = loadTeams();
    } catch {
      teams = [];
    }
    if (teams.length === 0) return null;
    const scored = teams.map((t) => {
      const names = new Set(
        t.slots.map((s) => s.pet?.name ?? "").filter(Boolean).map(normName)
      );
      const overlap = [...rosterSet].filter((n) => names.has(n)).length;
      const exact = names.size === rosterSet.size && overlap === rosterSet.size;
      return { team: t, overlap, exact };
    });
    const exactTeams = scored.filter((s) => s.exact);
    if (exactTeams.length === 0) {
      const near = scored.filter((s) => s.overlap >= 4).sort((a, b) => b.overlap - a.overlap)[0];
      if (near) {
        diagLog(
          "team-import",
          `\u81EA\u52A8\u4EE3\u5165\u672A\u547D\u4E2D\uFF08${source}\uFF09\uFF1A\u540D\u5355[${[...rosterSet].join("\u3001")}] \u4E0E\u300C${near.team.name}\u300D\u91CD\u5408 ${near.overlap}/${rosterSet.size}\uFF08\u975E\u7CBE\u786E \u21D2 \u4E0D\u64C5\u81EA\u4EE3\u5165\uFF0C\u53EF\u624B\u52A8\u9009\u62E9\uFF09`
        );
      } else {
        diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u672A\u547D\u4E2D\uFF08${source}\uFF09\uFF1A\u672C\u5730 ${teams.length} \u652F\u961F\u4F0D\u5747\u4E0E\u540D\u5355\u65E0\u8DB3\u91CF\u91CD\u5408`);
      }
      return null;
    }
    let pick = exactTeams[0].team;
    if (exactTeams.length > 1) {
      const lastId = (() => {
        try {
          return window.localStorage?.getItem(LAST_TEAM_KEY) ?? null;
        } catch {
          return null;
        }
      })();
      const last = exactTeams.find((s) => s.team.id === lastId);
      pick = last ? last.team : [...exactTeams].sort((a, b) => (b.team.updatedAt ?? 0) - (a.team.updatedAt ?? 0))[0].team;
      diagLog(
        "team-import",
        `\u81EA\u52A8\u4EE3\u5165\u6B67\u4E49\uFF08${exactTeams.length} \u652F\u540C\u540D\u540D\u5355\u961F\uFF09\uFF1A\u53D6${last ? "\u6700\u8FD1\u4F7F\u7528" : "\u6700\u8FD1\u66F4\u65B0"}\u961F\u300C${pick.name}\u300D\uFF08\u53EF\u624B\u52A8\u66F4\u6362\uFF09`
      );
    }
    const pets = await convertTeam(pick);
    const named = pets.filter((p) => p !== null).length;
    if (named === 0) {
      diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u653E\u5F03\uFF1A\u300C${pick.name}\u300D\u65E0\u53EF\u7528\u914D\u7F6E\u69FD\uFF08\u5168\u7A7A/\u968F\u673A\u4F4D\uFF09`);
      return null;
    }
    importedPets = pets;
    importedTeamName = pick.name;
    importedEpoch = getProtocolBattleEpoch();
    publishImportedSkills(pets);
    try {
      window.localStorage?.setItem(LAST_TEAM_KEY, pick.id);
    } catch {
    }
    diagLog(
      "team-import",
      `\u961F\u4F0D**\u81EA\u52A8\u4EE3\u5165**\uFF08${source}\uFF09\uFF1A\u300C${pick.name}\u300D\u914D\u7F6E\u69FD ${named}/${pets.length}\uFF08\u540D\u5355\u7CBE\u786E\u5339\u914D\uFF1B\u5F15\u64CE\u6211\u65B9\u4FA7\u4EE5\u6B64\u4E3A\u51C6\uFF0C\u8BC6\u522B\u4EC5\u4EA4\u53C9\u6821\u9A8C\uFF09`
    );
    return { teamId: pick.id, teamName: pick.name, pets };
  } catch (e) {
    diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\uFF09\uFF1A${String(e)}`);
    return null;
  }
}

// src/lib/assistantAutoPoller.ts
init_seedDataSource();

// ../shared-ui/src/theme/tokens.generated.ts
var colors = {
  primary: "var(--loy-primary, #5E7EA2)",
  primaryHover: "var(--loy-primary-hover, #4F6B8C)",
  primarySoft: "var(--loy-primary-soft, rgba(94,126,162,0.20))",
  secondary: "var(--loy-secondary, #A8BCD6)",
  accent: "var(--loy-accent, #ED6F21)",
  background: "var(--loy-bg, #FBF8F3)",
  backgroundSecondary: "var(--loy-bg-2, #F4EFE7)",
  surface: "var(--loy-surface, #FFFFFF)",
  surfaceSecondary: "var(--loy-surface-2, rgba(0,0,0,0.05))",
  surfaceSecondaryStrong: "var(--loy-surface-3, rgba(0,0,0,0.10))",
  navBackground: "var(--loy-nav-bg, rgba(255,255,255,0.88))",
  text: "var(--loy-text, rgba(0,0,0,0.89))",
  textSecondary: "var(--loy-text-2, rgba(0,0,0,0.60))",
  textTertiary: "var(--loy-text-3, rgba(0,0,0,0.40))",
  textFourth: "var(--loy-text-4, rgba(0,0,0,0.20))",
  border: "var(--loy-border, rgba(0,0,0,0.20))",
  borderStrong: "var(--loy-border-strong, rgba(0,0,0,0.20))",
  warning: "var(--loy-warning, #ED6F21)",
  warningBg: "var(--loy-warning-bg, rgba(237,111,33,0.10))",
  warningBorder: "var(--loy-warning-border, rgba(237,111,33,0.30))",
  error: "var(--loy-error, #E84026)",
  errorBg: "var(--loy-error-bg, rgba(232,64,38,0.10))",
  errorBorder: "var(--loy-error-border, rgba(232,64,38,0.30))",
  success: "var(--loy-success, #64BB5C)",
  info: "var(--loy-info, #2196F3)",
  traitActive: "var(--loy-trait-active, #00695C)",
  traitActiveBg: "var(--loy-trait-active-bg, #E0F2F1)",
  markClear: "var(--loy-mark-clear, #E84026)",
  type: {
    normal: "#90A4B8",
    grass: "#6BB85C",
    fire: "#DD6E50",
    water: "#5B9BD5",
    light: "#5BA8D5",
    ground: "#B0965E",
    ice: "#6FCAD8",
    dragon: "#D05268",
    electric: "#D0AC28",
    poison: "#9C64BC",
    bug: "#94AC44",
    fighting: "#D4844A",
    flying: "#64B4CC",
    cute: "#D06898",
    ghost: "#7C64A4",
    dark: "#A45474",
    machine: "#45C49C",
    phantom: "#888BDD"
  }
};
var colorsDark = {
  primary: "#7E9CC0",
  primaryHover: "#91ACC9",
  primarySoft: "rgba(126,156,192,0.20)",
  secondary: "#A8BCD6",
  accent: "#ED6F21",
  background: "#1B1917",
  backgroundSecondary: "#26231F",
  surface: "#2A2E34",
  surfaceSecondary: "rgba(255,255,255,0.05)",
  surfaceSecondaryStrong: "rgba(255,255,255,0.10)",
  navBackground: "rgba(42,46,52,0.88)",
  text: "rgba(255,255,255,0.89)",
  textSecondary: "rgba(255,255,255,0.60)",
  textTertiary: "rgba(255,255,255,0.40)",
  textFourth: "rgba(255,255,255,0.20)",
  border: "rgba(255,255,255,0.20)",
  borderStrong: "rgba(255,255,255,0.20)",
  warning: "#ED6F21",
  warningBg: "rgba(237,111,33,0.10)",
  warningBorder: "rgba(237,111,33,0.30)",
  error: "#E84026",
  errorBg: "rgba(232,64,38,0.10)",
  errorBorder: "rgba(232,64,38,0.30)",
  success: "#64BB5C",
  type: {
    normal: "#A8BACE",
    grass: "#84CC74",
    fire: "#EE8868",
    water: "#7AB5E5",
    light: "#7EC0E8",
    ground: "#C4AC74",
    ice: "#8DDFE8",
    dragon: "#E46C80",
    electric: "#E0C448",
    poison: "#B480D0",
    bug: "#ACC460",
    fighting: "#E89C60",
    flying: "#80CCDE",
    cute: "#E484B4",
    ghost: "#9480BC",
    dark: "#BC6C8C",
    machine: "#5DD8B0",
    phantom: "#A0A4EC"
  }
};
var spacing = {
  hairline: 1,
  chip: 2,
  micro: 3,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  section: 48
};
var listCard = {
  primaryAvatarSize: 44,
  primaryAvatarRadius: 11,
  typeIconSize: 14,
  formCountFontSize: 11,
  subCardIndent: 56,
  subCardPaddingV: 8,
  subCardPaddingH: 12,
  subCardRadius: 10,
  subCardFontSize: 13,
  traitIconSize: 20,
  skillIconSize: 20,
  skillIconRadius: 6,
  skillIconFontSize: 10
};
var typeBackground = {
  normal: "#EDF1F5",
  grass: "#ECF6E8",
  fire: "#FDEDE6",
  water: "#E8F2FB",
  light: "#E8F2FA",
  ground: "#F4EFE0",
  ice: "#E8F6FA",
  dragon: "#FCE8EC",
  electric: "#FCF6D8",
  poison: "#F4ECF8",
  bug: "#F0F6E0",
  fighting: "#FCEEE0",
  flying: "#E8F4FA",
  cute: "#FCEEF4",
  ghost: "#F0ECF8",
  dark: "#F8ECF0",
  machine: "#E8F8F2",
  phantom: "#F0F0FC",
  chipDark: "#1E293B"
};
var typography = {
  fontFamily: "'HarmonyOS Sans', 'HarmonyOS Sans SC', 'HarmonyOS Sans TC', sans-serif",
  h1: { fontSize: 30, fontWeight: 700, lineHeight: 1.2 },
  h2: { fontSize: 24, fontWeight: 700, lineHeight: 1.25 },
  h3: { fontSize: 20, fontWeight: 700, lineHeight: 1.3 },
  body: { fontSize: 16, fontWeight: 400, lineHeight: 1.5 },
  bodySmall: { fontSize: 14, fontWeight: 400, lineHeight: 1.43 },
  bodySecondary: { fontSize: 13, fontWeight: 400, lineHeight: 1.5 },
  caption: { fontSize: 12, fontWeight: 400, lineHeight: 1.33 },
  captionSecondary: { fontSize: 11, fontWeight: 400, lineHeight: 1.45 },
  tiny: { fontSize: 10, fontWeight: 400, lineHeight: 1.4 },
  displayLarge: { fontSize: 56, fontWeight: 300, lineHeight: 1.07 },
  displayMedium: { fontSize: 48, fontWeight: 300, lineHeight: 1.1 },
  displaySmall: { fontSize: 38, fontWeight: 300, lineHeight: 1.16 },
  titleLarge: { fontSize: 18, fontWeight: 500, lineHeight: 1.33 },
  titleMedium: { fontSize: 16, fontWeight: 500, lineHeight: 1.38 },
  titleSmall: { fontSize: 14, fontWeight: 500, lineHeight: 1.43 },
  titleTab: { fontSize: 15, fontWeight: 500, lineHeight: 1.33 },
  labelLarge: { fontSize: 12, fontWeight: 500, lineHeight: 1.33 },
  labelMedium: { fontSize: 12, fontWeight: 500, lineHeight: 1.2 },
  labelSmall: { fontSize: 12, fontWeight: 500, lineHeight: 1.2 },
  letterSpacing: { display: -0.44, title: -0.22, body: -0.14, label: -0.1, code: 4 }
};

// ../shared-ui/src/theme/typeColors.ts
function luminance(hex) {
  const c = hex.replace("#", "");
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function textColorFor(hex) {
  return luminance(hex) > 0.4 ? "#000000" : "#FFFFFF";
}
var typeBackgrounds = {
  normal: typeBackground.normal,
  grass: typeBackground.grass,
  fire: typeBackground.fire,
  water: typeBackground.water,
  light: typeBackground.light,
  ground: typeBackground.ground,
  ice: typeBackground.ice,
  dragon: typeBackground.dragon,
  electric: typeBackground.electric,
  poison: typeBackground.poison,
  bug: typeBackground.bug,
  fighting: typeBackground.fighting,
  flying: typeBackground.flying,
  cute: typeBackground.cute,
  ghost: typeBackground.ghost,
  dark: typeBackground.dark,
  machine: typeBackground.machine,
  phantom: typeBackground.phantom
};
var typeColorMap = {
  normal: { type: "normal", label: "\u666E\u901A", i18nKey: "type_name_normal", color: colors.type.normal, background: typeBackgrounds.normal, textColor: textColorFor(colors.type.normal) },
  grass: { type: "grass", label: "\u8349", i18nKey: "type_name_grass", color: colors.type.grass, background: typeBackgrounds.grass, textColor: textColorFor(colors.type.grass) },
  fire: { type: "fire", label: "\u706B", i18nKey: "type_name_fire", color: colors.type.fire, background: typeBackgrounds.fire, textColor: textColorFor(colors.type.fire) },
  water: { type: "water", label: "\u6C34", i18nKey: "type_name_water", color: colors.type.water, background: typeBackgrounds.water, textColor: textColorFor(colors.type.water) },
  light: { type: "light", label: "\u5149", i18nKey: "type_name_light", color: colors.type.light, background: typeBackgrounds.light, textColor: textColorFor(colors.type.light) },
  ground: { type: "ground", label: "\u5730", i18nKey: "type_name_ground", color: colors.type.ground, background: typeBackgrounds.ground, textColor: textColorFor(colors.type.ground) },
  ice: { type: "ice", label: "\u51B0", i18nKey: "type_name_ice", color: colors.type.ice, background: typeBackgrounds.ice, textColor: textColorFor(colors.type.ice) },
  dragon: { type: "dragon", label: "\u9F99", i18nKey: "type_name_dragon", color: colors.type.dragon, background: typeBackgrounds.dragon, textColor: textColorFor(colors.type.dragon) },
  electric: { type: "electric", label: "\u7535", i18nKey: "type_name_electric", color: colors.type.electric, background: typeBackgrounds.electric, textColor: textColorFor(colors.type.electric) },
  poison: { type: "poison", label: "\u6BD2", i18nKey: "type_name_poison", color: colors.type.poison, background: typeBackgrounds.poison, textColor: textColorFor(colors.type.poison) },
  bug: { type: "bug", label: "\u866B", i18nKey: "type_name_bug", color: colors.type.bug, background: typeBackgrounds.bug, textColor: textColorFor(colors.type.bug) },
  fighting: { type: "fighting", label: "\u6B66", i18nKey: "type_name_fighting", color: colors.type.fighting, background: typeBackgrounds.fighting, textColor: textColorFor(colors.type.fighting) },
  flying: { type: "flying", label: "\u7FFC", i18nKey: "type_name_flying", color: colors.type.flying, background: typeBackgrounds.flying, textColor: textColorFor(colors.type.flying) },
  cute: { type: "cute", label: "\u840C", i18nKey: "type_name_cute", color: colors.type.cute, background: typeBackgrounds.cute, textColor: textColorFor(colors.type.cute) },
  ghost: { type: "ghost", label: "\u5E7D", i18nKey: "type_name_ghost", color: colors.type.ghost, background: typeBackgrounds.ghost, textColor: textColorFor(colors.type.ghost) },
  dark: { type: "dark", label: "\u6076", i18nKey: "type_name_dark", color: colors.type.dark, background: typeBackgrounds.dark, textColor: textColorFor(colors.type.dark) },
  machine: { type: "machine", label: "\u673A\u68B0", i18nKey: "type_name_machine", color: colors.type.machine, background: typeBackgrounds.machine, textColor: textColorFor(colors.type.machine) },
  phantom: { type: "phantom", label: "\u5E7B", i18nKey: "type_name_phantom", color: colors.type.phantom, background: typeBackgrounds.phantom, textColor: textColorFor(colors.type.phantom) }
};
var allElementTypes = Object.keys(typeColorMap);
var typeBrandColorsDark = {
  normal: colorsDark.type.normal,
  grass: colorsDark.type.grass,
  fire: colorsDark.type.fire,
  water: colorsDark.type.water,
  light: colorsDark.type.light,
  ground: colorsDark.type.ground,
  ice: colorsDark.type.ice,
  dragon: colorsDark.type.dragon,
  electric: colorsDark.type.electric,
  poison: colorsDark.type.poison,
  bug: colorsDark.type.bug,
  fighting: colorsDark.type.fighting,
  flying: colorsDark.type.flying,
  cute: colorsDark.type.cute,
  ghost: colorsDark.type.ghost,
  dark: colorsDark.type.dark,
  machine: colorsDark.type.machine,
  phantom: colorsDark.type.phantom
};
var typeChipBackgroundDark = typeBackground.chipDark;

// ../shared-ui/src/hooks/useTheme.ts
var import_react2 = __toESM(require_react(), 1);

// ../shared-ui/src/hooks/useMediaQuery.ts
var import_react3 = __toESM(require_react(), 1);

// ../shared-ui/src/components/ResponsiveLayout.tsx
var import_jsx_runtime = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/ResponsiveCardGrid.tsx
var import_jsx_runtime2 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/HarmonyCard.tsx
var import_react4 = __toESM(require_react(), 1);
var import_jsx_runtime3 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Skeleton.tsx
var import_react5 = __toESM(require_react(), 1);
var import_jsx_runtime4 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/EmptyState.tsx
var import_jsx_runtime5 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/ErrorBoundary.tsx
var import_react6 = __toESM(require_react(), 1);
var import_jsx_runtime6 = __toESM(require_jsx_runtime(), 1);
var wrapStyle = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  padding: spacing.xl,
  gap: spacing.md,
  textAlign: "center"
};
var titleStyle = {
  ...typography.body,
  fontWeight: 600,
  color: colors.textSecondary
};
var detailStyle = {
  ...typography.bodySmall,
  color: colors.textTertiary,
  maxWidth: 560,
  whiteSpace: "pre-wrap",
  wordBreak: "break-all"
};
var buttonStyle = {
  marginTop: spacing.sm,
  padding: "8px 24px",
  borderRadius: 8,
  border: "none",
  background: colors.primary,
  color: "#FFFFFF",
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 600
};

// ../shared-ui/src/components/SectionTitle.tsx
var import_jsx_runtime7 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/SearchFilterBar.tsx
var import_jsx_runtime8 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Dropdown.tsx
var import_react7 = __toESM(require_react(), 1);
var import_jsx_runtime9 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/RadarChart.tsx
var import_jsx_runtime10 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/TraitIcon.tsx
var import_react8 = __toESM(require_react(), 1);
var import_jsx_runtime11 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/BuffIcon.tsx
var import_react9 = __toESM(require_react(), 1);
var import_jsx_runtime12 = __toESM(require_jsx_runtime(), 1);
var groupColors = {
  buff: colors.success,
  debuff: colors.error,
  mark: colors.primary,
  weather: colors.warning,
  other: colors.textTertiary
};

// ../shared-ui/src/components/TagEditor.tsx
var import_react10 = __toESM(require_react(), 1);
var import_jsx_runtime13 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/TermRichText.tsx
var import_react11 = __toESM(require_react(), 1);
var import_react_dom = __toESM(require_react_dom(), 1);
var import_jsx_runtime14 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Button.tsx
var import_react12 = __toESM(require_react(), 1);
var import_jsx_runtime15 = __toESM(require_jsx_runtime(), 1);
var sizeStyles = {
  sm: {
    padding: `${spacing.xs}px ${spacing.sm}px`,
    fontSize: typography.caption.fontSize,
    borderRadius: 6
  },
  md: {
    padding: `${spacing.sm}px ${spacing.md}px`,
    fontSize: typography.body.fontSize,
    borderRadius: 8
  },
  lg: {
    padding: `${spacing.md}px ${spacing.lg}px`,
    fontSize: typography.h3.fontSize,
    borderRadius: 10
  }
};

// ../shared-ui/src/components/Card.tsx
var import_react13 = __toESM(require_react(), 1);
var import_jsx_runtime16 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/TypeIcon.tsx
var import_react14 = __toESM(require_react(), 1);
var import_jsx_runtime17 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/PetAvatar.tsx
var import_react15 = __toESM(require_react(), 1);
var import_jsx_runtime18 = __toESM(require_jsx_runtime(), 1);
var PLACEHOLDER_RADIUS_RATIO = listCard.primaryAvatarRadius / listCard.primaryAvatarSize;

// ../shared-ui/src/components/SkillIcon.tsx
var import_react16 = __toESM(require_react(), 1);
var import_jsx_runtime19 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/StatBar.tsx
var import_jsx_runtime20 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Modal.tsx
var import_react17 = __toESM(require_react(), 1);
var import_jsx_runtime21 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/ConfirmModal.tsx
var import_jsx_runtime22 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/CountdownButton.tsx
var import_react18 = __toESM(require_react(), 1);
var import_jsx_runtime23 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/BloodlineIcon.tsx
var import_react19 = __toESM(require_react(), 1);
var import_jsx_runtime24 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/hooks/useNavigationGuard.ts
var import_react20 = __toESM(require_react(), 1);

// ../shared-ui/src/components/ListView.tsx
var import_react21 = __toESM(require_react(), 1);
var import_jsx_runtime25 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Tabs.tsx
var import_jsx_runtime26 = __toESM(require_jsx_runtime(), 1);

// ../shared-ui/src/components/Toast.tsx
var import_react22 = __toESM(require_react(), 1);
var import_jsx_runtime27 = __toESM(require_jsx_runtime(), 1);
var TYPE_STYLES = {
  info: { icon: "\u2139\uFE0F", bg: colors.surface, border: colors.primary },
  success: { icon: "\u2705", bg: colors.surface, border: colors.success },
  error: { icon: "\u274C", bg: colors.surface, border: colors.error },
  warning: { icon: "\u26A0\uFE0F", bg: colors.surface, border: colors.warning }
};
var ToastContext = (0, import_react22.createContext)(null);

// ../web-app/src/data/trainingReference.ts
var STAT_KEY_BY_LABEL = {
  \u751F\u547D: "hp",
  \u7269\u653B: "attack",
  \u9B54\u653B: "magic_attack",
  \u7269\u9632: "defense",
  \u9B54\u9632: "magic_defense",
  \u901F\u5EA6: "speed"
};
var LABEL_BY_STAT_KEY = Object.fromEntries(Object.entries(STAT_KEY_BY_LABEL).map(([label, key]) => [key, label]));

// src/lib/assistantAutoPoller.ts
init_battleCore();

// src/lib/assistantReplayFrames.ts
var MAX_FRAMES = 60;
var frames = [];
function mapPet(pet) {
  return {
    id: String(pet.instance_id),
    name: pet.name,
    types: [...pet.types ?? []],
    hp: pet.hp,
    maxHp: pet.max_hp,
    energy: pet.energy,
    energyCap: pet.energy_cap ?? null,
    fainted: pet.fainted,
    traitName: pet.trait_name ?? null,
    bloodlineType: null,
    bloodlineElement: null,
    statusEffects: (pet.status_effects ?? []).map((se) => ({ status_type: se.type, stacks: se.stacks })),
    statBuffs: [
      ...(pet.buffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: b.polarity === "debuff" ? "debuff" : "buff",
        ...b.display ? { display: b.display } : {}
      })),
      ...(pet.permanent_buffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: "buff",
        ...b.display ? { display: b.display } : {}
      })),
      ...(pet.permanent_debuffs ?? []).map((b) => ({
        label: b.display ?? b.key,
        stacks: b.stacks,
        kind: "debuff",
        ...b.display ? { display: b.display } : {}
      }))
    ]
  };
}
function mapSide(view, fallbackName) {
  if (!view) return { playerName: fallbackName, pets: [], currentIndex: -1 };
  return {
    playerName: view.player_name || fallbackName,
    pets: (view.pets ?? []).map(mapPet),
    currentIndex: typeof view.current_idx === "number" ? view.current_idx : -1,
    // 深拷印记/贡献：引擎快照对象可能被后续注入复用，帧必须冻结在采集时刻。
    posMark: view.pos_mark ? { type: view.pos_mark.type, stacks: view.pos_mark.stacks } : null,
    negMark: view.neg_mark ? { type: view.neg_mark.type, stacks: view.neg_mark.stacks } : null,
    devotions: { ...view.devotions ?? {} },
    resonanceLeft: view.resonance_uses_left,
    resonanceCooldown: view.resonance_cooldown
  };
}
function mapActions(lines) {
  return lines.map((a) => ({
    side: a.side,
    kind: a.kind,
    text: a.text,
    ...a.damage != null ? { damage: a.damage } : {},
    ...a.hpAfter != null ? { hpAfter: a.hpAfter } : {},
    ...a.effectId != null ? { effectId: a.effectId } : {}
  }));
}
function truthSide(side, energy) {
  const tr = getProtocolTruth();
  const s = tr[side];
  const hpByName = {};
  for (const [name, value] of Object.entries(s?.hpByName ?? {})) {
    hpByName[name] = { hp: value.hp, hpMax: value.hpMax };
  }
  return {
    ...s?.activeName ? { activeName: s.activeName } : {},
    hpByName,
    energyByName: { ...energy[side] ?? {} }
  };
}
function captureReplayFrame(params) {
  try {
    const { round, snap } = params;
    if (!Number.isFinite(round) || round <= 0) return;
    const lines = params.actions ?? getRoundHistory().find((r) => r.round === round)?.actions ?? [];
    const actions = mapActions(lines);
    const homeIdx = snap && typeof snap.home_side_idx === "number" ? snap.home_side_idx : 0;
    const myView = snap?.sides?.[homeIdx] ?? null;
    const oppView = snap?.sides?.[1 - homeIdx] ?? null;
    const available = !!(snap && myView && oppView);
    const energy = getProtocolEnergyBySide();
    const frame = {
      turn: round,
      weather: snap?.weather ?? null,
      weatherTurns: typeof snap?.weather_turns === "number" ? snap.weather_turns : 0,
      my: mapSide(myView, "\u6211\u65B9"),
      opp: mapSide(oppView, "\u654C\u65B9"),
      truth: { my: truthSide("my", energy), opp: truthSide("enemy", energy) },
      actions,
      shadow: { available, ...params.degraded ? { degraded: true } : {} }
    };
    const at = frames.findIndex((f) => f.turn === round);
    if (at >= 0) frames[at] = frame;
    else frames.push(frame);
    if (frames.length > MAX_FRAMES) frames = frames.slice(frames.length - MAX_FRAMES);
  } catch (e) {
    console.debug("[replay-frames] \u91C7\u96C6\u5F02\u5E38\uFF08\u5FFD\u7565\uFF09", e);
  }
}

// smoke_10b_stubs/eventTracker.mjs
var events = [];
function trackEvent(...args) {
  events.push(args);
}

// smoke_9a_stubs/pvpRecords.mjs
function createPvpRecordUploader() {
  return {
    handleSettle: async () => ({ status: "stub" })
  };
}
async function uploadPvpBattleRecord() {
  return false;
}

// ../web-app/src/api/pvpUploadQueue.ts
var DEFAULT_MAX_ENTRIES = 500;
var DEFAULT_MAX_BYTES = 35e5;
var PVP_UPLOAD_QUEUE_STORAGE_KEY = "loy_pvp_upload_queue_v1";
function errorStatus(e) {
  const status2 = e?.response?.status;
  return typeof status2 === "number" && Number.isFinite(status2) ? status2 : null;
}
function errorMessage(e) {
  if (e instanceof Error) return e.message;
  return String(e ?? "unknown");
}
function isPermanentFailure(status2) {
  return status2 !== null && status2 >= 400 && status2 < 500 && status2 !== 401 && status2 !== 403 && status2 !== 408 && status2 !== 429;
}
function sanitize(entries) {
  if (!Array.isArray(entries)) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw;
    const record = e.record;
    if (!record || record.realPvp !== true || typeof record.battleId !== "string" || !record.battleId) continue;
    if (seen.has(record.battleId)) continue;
    seen.add(record.battleId);
    out.push({
      record,
      queuedAt: typeof e.queuedAt === "string" ? e.queuedAt : "",
      attempts: typeof e.attempts === "number" && e.attempts >= 0 ? e.attempts : 0,
      lastError: typeof e.lastError === "string" ? e.lastError : null,
      lastAttemptAt: typeof e.lastAttemptAt === "string" ? e.lastAttemptAt : null
    });
  }
  return out;
}
function createPvpUploadQueue(deps) {
  const maxEntries = Math.max(1, deps.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxBytes = Math.max(1024, deps.maxBytes ?? DEFAULT_MAX_BYTES);
  let entries = [];
  let lastError = null;
  let lastSuccessAt = null;
  let flushing = null;
  try {
    entries = sanitize(deps.storage.load());
  } catch (e) {
    lastError = `\u8BFB\u53D6\u961F\u5217\u5931\u8D25\uFF1A${errorMessage(e)}`;
    deps.log?.(lastError);
    entries = [];
  }
  function persist() {
    let size = 0;
    try {
      size = JSON.stringify(entries).length;
    } catch (e) {
      lastError = `\u5E8F\u5217\u5316\u961F\u5217\u5931\u8D25\uFF1A${errorMessage(e)}`;
      deps.log?.(lastError);
      return;
    }
    let dropped = 0;
    while (entries.length > 0 && (entries.length > maxEntries || size > maxBytes)) {
      const [oldest, ...rest] = entries;
      entries = rest;
      dropped += 1;
      size = JSON.stringify(entries).length;
      if (oldest) {
        deps.log?.(
          `\u961F\u5217\u8D85\u9650\u4E22\u5F03\u6700\u65E7\u4E00\u5C40\uFF1AbattleId=${oldest.record.battleId} attempts=${oldest.attempts} \u539F\u56E0=${oldest.lastError ?? "-"}`
        );
      }
    }
    if (dropped > 0) {
      deps.log?.(`\u961F\u5217\u5BB9\u91CF\u88C1\u526A\uFF1A\u4E22\u5F03 ${dropped} \u5C40\uFF08\u4E0A\u9650 ${maxEntries} \u6761 / ${maxBytes} \u5B57\u8282\uFF09`);
    }
    try {
      deps.storage.save(entries);
    } catch (e) {
      lastError = `\u5199\u5165\u961F\u5217\u5931\u8D25\uFF08\u4FDD\u7559\u5185\u5B58\u6001\uFF09\uFF1A${errorMessage(e)}`;
      deps.log?.(lastError);
    }
  }
  function enqueue(record) {
    if (!record || record.realPvp !== true || typeof record.battleId !== "string" || !record.battleId) {
      deps.log?.("\u62D2\u7EDD\u5165\u961F\uFF1A\u975E PVP \u5C40 / battleId \u7F3A\u5931");
      return false;
    }
    const existing = entries.find((e) => e.record.battleId === record.battleId);
    if (existing) {
      existing.record = record;
      deps.log?.(`\u540C\u5C40\u5DF2\u5728\u961F\u5217\uFF0C\u66F4\u65B0\u8F7D\u8377\uFF1AbattleId=${record.battleId}`);
    } else {
      entries.push({
        record,
        queuedAt: deps.now(),
        attempts: 0,
        lastError: null,
        lastAttemptAt: null
      });
      deps.log?.(`\u5165\u961F\uFF1AbattleId=${record.battleId} \u5F85\u91CD\u8BD5=${entries.length}`);
    }
    persist();
    return true;
  }
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      const snapshot = entries.slice();
      const currentById = new Map(entries.map((e) => [e.record.battleId, e]));
      let uploaded = 0;
      let duplicate = 0;
      let dropped = 0;
      let failed = 0;
      const remaining = [];
      for (const entry of snapshot) {
        try {
          const stored = await deps.post(entry.record);
          if (stored) {
            uploaded += 1;
          } else {
            duplicate += 1;
          }
          lastSuccessAt = deps.now();
          lastError = null;
        } catch (e) {
          const status2 = errorStatus(e);
          const message = errorMessage(e);
          lastError = message;
          if (isPermanentFailure(status2)) {
            dropped += 1;
            deps.log?.(`\u4E22\u5F03\uFF08HTTP ${status2}\uFF09\uFF1AbattleId=${entry.record.battleId} ${message}`);
          } else {
            failed += 1;
            const latest = currentById.get(entry.record.battleId) ?? entry;
            remaining.push({
              ...latest,
              attempts: latest.attempts + 1,
              lastError: message,
              lastAttemptAt: deps.now()
            });
          }
        }
      }
      const processed = new Set(snapshot.map((e) => e.record.battleId));
      const addedDuringFlush = entries.filter((e) => !processed.has(e.record.battleId));
      entries = [...remaining, ...addedDuringFlush];
      persist();
      const result = {
        uploaded,
        duplicate,
        dropped,
        failed,
        pending: entries.length
      };
      if (dropped > 0 || failed > 0) {
        try {
          deps.onFlush?.(result);
        } catch {
        }
      }
      if (uploaded + duplicate + dropped + failed > 0) {
        deps.log?.(
          `\u8865\u53D1\u5B8C\u6210\uFF1A\u6210\u529F ${uploaded} / \u5E42\u7B49\u547D\u4E2D ${duplicate} / \u4E22\u5F03 ${dropped} / \u5F85\u91CD\u8BD5 ${failed} / \u5269\u4F59 ${entries.length}`
        );
      }
      return result;
    })().finally(() => {
      flushing = null;
    });
    return flushing;
  }
  function stats() {
    return { pending: entries.length, lastError, lastSuccessAt };
  }
  function start(opts) {
    const intervalMs = Math.max(3e4, opts?.intervalMs ?? 5 * 60 * 1e3);
    void flush();
    const timer = setInterval(() => {
      void flush();
    }, intervalMs);
    const onOnline = () => {
      deps.log?.("\u7F51\u7EDC\u6062\u590D\uFF0C\u89E6\u53D1\u8865\u53D1");
      void flush();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
    }
    return () => {
      clearInterval(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
      }
    };
  }
  return { enqueue, flush, stats, start };
}
function createLocalStoragePvpQueueStorage(key = PVP_UPLOAD_QUEUE_STORAGE_KEY) {
  return {
    load() {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    },
    save(entries) {
      globalThis.localStorage?.setItem(key, JSON.stringify(entries));
    }
  };
}

// src/lib/assistantAutoPoller.ts
var SENTINEL_INTERVAL_MS = 200;
var COARSE_INTERVAL_MS = 3e3;
var MAX_CONSECUTIVE_IDLE = 5;
var IDLE_BACKOFF_MS = 8e3;
var MAX_TICK_MS = 4e3;
var MAX_WATCHDOG_TIMEOUTS = 3;
function nextIntervalMs(consecutiveIdle) {
  if (consecutiveIdle > MAX_CONSECUTIVE_IDLE) return IDLE_BACKOFF_MS;
  if (consecutiveIdle > 0) return COARSE_INTERVAL_MS;
  return SENTINEL_INTERVAL_MS;
}
var AutoRecordPoller = class {
  running = false;
  active = false;
  tickInFlight = false;
  consecutiveIdle = 0;
  /** 连续看门狗超时次数（2026-09-16：超时 → 退档重排 + 连续超限再降频，防重链叠加）。 */
  watchdogTimeouts = 0;
  tickTimer = null;
  watchdogTimer = null;
  /** 单次轮询触发回调；返回本轮处理结果（同步判定，异步链经 notifyXxx 复位）。 */
  onPollTick = null;
  /** 是否正在轮询（目标前台 + 已启动）。 */
  get isPolling() {
    return this.running && this.active;
  }
  /** 启用轮询（用户启动即视为已在游戏：强制前台活跃并立即调度首帧）。 */
  start() {
    if (this.running) return;
    this.running = true;
    this.active = true;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
    this.scheduleNext(0);
  }
  /** 停止轮询并清除挂起回调。 */
  stop() {
    this.running = false;
    this.active = false;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
  }
  /** 目标前台状态变化：进入前台立即轮询；离开前台暂停并清挂起回调。 */
  setForeground(foreground) {
    if (this.active === foreground) return;
    this.active = foreground;
    this.clearTimers();
    this.tickInFlight = false;
    this.consecutiveIdle = 0;
    if (this.running && foreground) this.scheduleNext(0);
  }
  /**
   * 识别完成后由识别侧调用（复位防重入 + 决定下一轮节奏）。
   * @param detectedBattle 是否识别到对局战斗场景（battle/battle_7skills/battle_result；
   * 桌面口径与 Android 略有偏差：首发回退档属非战斗界面，按对局外粗判节奏计）
   */
  notifyRecognitionDone(detectedBattle) {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.consecutiveIdle = detectedBattle ? 0 : this.consecutiveIdle + 1;
    this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
  }
  /** 哨兵跳过回调：画面无变化跳过识别，按当前场景档位快速调度下一轮，不计空转。 */
  notifyFrameSkipped() {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
  }
  /** 截图不可用回调（桌面适配：capture 异步失败路径；按粗判档慢速重试，不计空转）。 */
  notifyCaptureUnavailable() {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.watchdogTimeouts = 0;
    this.scheduleNext(COARSE_INTERVAL_MS);
  }
  /**
   * 本轮被跳过：上一轮重链仍在飞，不叠加新链（2026-09-16 新增，防重链叠加）。
   *
   * 由识别侧在「检测到上一轮尚未收敛」时调用（见 runPollCycle 的 cycleInFlight 门禁）。
   * 按粗判档重排、**不清空 watchdogTimeouts**（仍处异常态，继续累计直到真正收敛）。
   */
  notifyOverrun() {
    if (!this.running) return;
    this.clearWatchdog();
    this.tickInFlight = false;
    this.scheduleNext(COARSE_INTERVAL_MS);
  }
  clearWatchdog() {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }
  clearTimers() {
    this.clearWatchdog();
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }
  /**
   * 看门狗（超时自愈）：ENTERED 后 MAX_TICK_MS 内未复位 → 强制清防重入并调度下一轮。
   *
   * 2026-09-16 治卡顿修正：超时说明上一轮**识别重链仍在飞**（截图 + OCR 推理远超 4s，或被
   * WebView2 节流），此时若按 `nextIntervalMs(consecutiveIdle)`（对局中 = 哨兵档 200ms）立刻重排，
   * 新轮会在旧重链未结束时再次压入截图 / OCR ⇒ 重链层层叠加，主线程与 OCR 串行槽双双饱和，
   * 表现为用户所述「卡顿很久」。现改为**退档到粗判档**重排（给在飞重链留出收敛时间），
   * 并以 `watchdogTimeouts` 计数：连续超限（≥ MAX_WATCHDOG_TIMEOUTS）进一步降到空闲档。
   * 该计数在任一正常收敛回调（notifyRecognitionDone / notifyFrameSkipped /
   * notifyCaptureUnavailable）中清零。
   */
  armWatchdog() {
    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (!this.running || !this.active) return;
      if (!this.tickInFlight) return;
      this.tickInFlight = false;
      this.watchdogTimeouts += 1;
      diagLog(
        "auto",
        `\u770B\u95E8\u72D7\u8D85\u65F6 #${this.watchdogTimeouts}\uFF08\u7B2C ${this.watchdogTimeouts > MAX_WATCHDOG_TIMEOUTS ? "\u7A7A\u95F2" : "\u7C97\u5224"}\u6863\u91CD\u6392\uFF0C\u9632\u91CD\u94FE\u53E0\u52A0\uFF09`
      );
      this.scheduleNext(
        this.watchdogTimeouts > MAX_WATCHDOG_TIMEOUTS ? IDLE_BACKOFF_MS : COARSE_INTERVAL_MS
      );
    }, MAX_TICK_MS);
  }
  scheduleNext(delayMs) {
    if (!this.running || !this.active || this.tickInFlight) return;
    if (this.tickTimer !== null) clearTimeout(this.tickTimer);
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      if (!this.running || !this.active) return;
      const result = this.onPollTick?.() ?? "capture_unavailable";
      if (result === "entered") {
        this.tickInFlight = true;
        this.armWatchdog();
      } else if (result === "frame_skipped") {
        this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
      } else {
        this.scheduleNext(COARSE_INTERVAL_MS);
      }
    }, delayMs);
  }
  /**
   * 事件驱动插队（ADR-084）：协议关键事件到达（EV_VISION_KICK）时清掉等待中的定时器、
   * 立即跑一轮——把「档位间隔等待」（对局中 200ms）换成「事件到了就看」。上一轮未收敛
   * （tickInFlight）时让位不插（防重链叠加，与 scheduleNext 同防重入语义）。
   * 未插队成功时定时器链按原档位自然轮询兜底。
   */
  kick() {
    if (!this.running || !this.active || this.tickInFlight) return;
    if (this.tickTimer !== null) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    const result = this.onPollTick?.() ?? "capture_unavailable";
    if (result === "entered") {
      this.tickInFlight = true;
      this.armWatchdog();
    } else if (result === "frame_skipped") {
      this.scheduleNext(nextIntervalMs(this.consecutiveIdle));
    } else {
      this.scheduleNext(COARSE_INTERVAL_MS);
    }
  }
};
var CONTEXT_NONCE = (() => {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return `t${Date.now().toString(36).slice(-6)}`;
  }
})();
var poller = new AutoRecordPoller();
var voter = new SceneVoter();
var session = new AssistantBattleSession({ normalizeName: normalizeTradToSimp });
var visionConf = {
  my: Array.from({ length: 6 }, () => 0),
  enemy: Array.from({ length: 6 }, () => 0)
};
var mirrorTurn = 0;
var engineActive = false;
var engineSnapshot = null;
var engineHomeIdx = 0;
var assistantTrainingRecorder = createTurnRecorder({ sideIdx: () => engineHomeIdx });
var selectionUiTracker = createDesktopSelectionTracker("selection");
var engineMisaligned = false;
var latestRankVision = null;
var pvpUploadQueue = createPvpUploadQueue({
  post: uploadPvpBattleRecord,
  storage: createLocalStoragePvpQueueStorage(),
  now: () => (/* @__PURE__ */ new Date()).toISOString(),
  log: (message) => diagLog("pvp-queue", message),
  // ADR-203 D8：异常轮次上报 `upload_queue` 埋点（失败保留重试 / 确定性 4xx 丢弃）。
  // 正常补发不产生事件——该事件量应长期为 0，一涨即说明上报链路有问题。
  onFlush: (r) => {
    trackEvent(TrackEvents.UPLOAD_QUEUE, {
      queue: "pvp_battle",
      result: r.dropped > 0 && r.failed === 0 ? "dropped" : "failed",
      pending: r.pending,
      failed: r.failed
    });
  }
});
var pvpRecordUploader = createPvpRecordUploader({
  fetchRoster: async () => {
    try {
      const raw = await invoke("assistant_protocol_roster");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },
  fetchMyPlayerId: async () => {
    try {
      const raw = await invoke("load_assistant_own_identity");
      if (raw) {
        const obj = JSON.parse(raw);
        if (typeof obj.playerId === "number" && obj.playerId > 0) {
          const source = typeof obj.source === "string" ? obj.source : "legacy";
          diagLog("pvp-queue", `PVP\u8EAB\u4EFD\uFF1ARust \u951A\u70B9 ${obj.playerId}\uFF08source=${source}\uFF09`);
          return obj.playerId;
        }
      }
    } catch {
    }
    const auto = getMyPlayerId();
    if (typeof auto === "number" && auto > 0) {
      diagLog("pvp-queue", `PVP\u8EAB\u4EFD\uFF1A\u534F\u8BAE\u81EA\u52A8\u5224\u5B9A ${auto}`);
      return auto;
    }
    diagLog("pvp-queue", "PVP\u8EAB\u4EFD\uFF1A\u672A\u5224\u5B9A\uFF08\u672C\u5C40\u80DC\u8D1F\u4E0D\u8BA1\uFF0C\u8BB0\u5F55\u4ECD\u4E0A\u4F20\uFF09");
    return null;
  },
  fetchRankVision: async () => latestRankVision,
  /** ADR-135 P1.5：对手身份（0x3bc 资料块缓存：role id + 昵称）——服务端身份索引的主键原料。 */
  fetchOpponentIdentity: async () => {
    try {
      const raw = await invoke("assistant_opponent_profile");
      if (!raw) return null;
      const p = JSON.parse(raw);
      const roleId = typeof p?.roleId === "number" && Number.isFinite(p.roleId) && p.roleId > 0 ? p.roleId : null;
      const nickname = typeof p?.nickname === "string" && p.nickname.trim() ? p.nickname.trim() : null;
      return roleId === null && nickname === null ? null : { roleId, nickname };
    } catch {
      return null;
    }
  },
  /** ADR-135 P1-b：单局时长摘要（settle 时缓存直拉；含 DBT-PROTO-017 近似声明字段）。 */
  fetchTimingSummary: async () => {
    try {
      const raw = await invoke("assistant_timing_summary");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  },
  /** ADR-135 P1-c：局内博弈习惯聚合（wasm 敌手模型导出；缺席容忍、旧壳静默 null）。 */
  fetchHabitSummary: async () => {
    try {
      const { battleEnemyModelSummary: battleEnemyModelSummary2 } = await Promise.resolve().then(() => (init_battleCore(), battleCore_exports));
      const habit = battleEnemyModelSummary2()?.habit;
      return habit && typeof habit === "object" ? habit : null;
    } catch {
      return null;
    }
  },
  now: () => (/* @__PURE__ */ new Date()).toISOString(),
  // ADR-177 P0：上传异常交持久化队列（启动/结算/定时/网络恢复补发）。
  enqueue: (record) => {
    void pvpUploadQueue.enqueue(record);
  },
  log: (message) => diagLog("pvp-queue", message)
});
function pickEnforceTargetSlot(pets, belongsToRoster, currentIdx) {
  const placeholder = [];
  const phantom = [];
  pets.forEach((p, i) => {
    const pn = typeof p?.name === "string" ? p.name : "";
    if (!pn || pn.startsWith("\u672A\u77E5\u7CBE\u7075")) {
      placeholder.push(i);
      return;
    }
    if (!belongsToRoster(pn)) phantom.push(i);
  });
  const ordered = [
    ...placeholder.filter((i) => i !== currentIdx).map((idx) => ({ idx, kind: "placeholder" })),
    ...phantom.filter((i) => i !== currentIdx).map((idx) => ({ idx, kind: "phantom" }))
  ];
  if (ordered.length > 0) return ordered[0];
  if (placeholder.includes(currentIdx)) return { idx: currentIdx, kind: "placeholder" };
  if (phantom.includes(currentIdx)) return { idx: currentIdx, kind: "phantom" };
  return { idx: -1, kind: "none" };
}
function levenshteinAtMost1(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (long.length === short.length) {
    let diff = 0;
    for (let i2 = 0; i2 < short.length; i2 += 1) {
      if (short[i2] !== long[i2] && (diff += 1) > 1) return false;
    }
    return true;
  }
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
    } else {
      skip += 1;
      j += 1;
      if (skip > 1) return false;
    }
  }
  return true;
}
function nameMatches(a, b) {
  const ka = normalizeTradToSimp(catalogNameKey(a));
  const kb = normalizeTradToSimp(catalogNameKey(b));
  if (ka === kb || ka.includes(kb) || kb.includes(ka)) return true;
  if (Math.abs(ka.length - kb.length) > 1) return false;
  return levenshteinAtMost1(ka, kb);
}
var engineSlotMapState = { my: null, enemy: null };
registerStarterCorrectionApplier((corr) => {
  void maybeAutoImportTeam("\u786E\u8BA4\u56DE\u6CE8", corr.names);
  void applyStarterCorrectionToEngine(corr);
});
registerRoundCloseDriver((info) => driveEngineFromClosedRound(info));
registerEngineSnapshotRefresher(() => {
  if (!engineActive) return;
  const snap = battleCurrentSnapshot();
  if (snap) {
    engineSnapshot = snap;
    adoptEngineSnapshot(snap);
  }
});
var protocolSkillPoolKey = "";
async function syncEngineSkillsFromProtocolPool(source) {
  if (!engineActive || !engineSnapshot) return;
  try {
    const pool = getProtocolSkillPoolBySide();
    const key = JSON.stringify({ my: pool.my, enemy: pool.enemy });
    if (key === protocolSkillPoolKey) return;
    protocolSkillPoolKey = key;
    const skillList = await loadSkillCatalog();
    const byId = new Map(skillList.map((s) => [s.id, s]));
    for (const side of ["my", "enemy"]) {
      const sideIdx = side === "my" ? engineHomeIdx : 1 - engineHomeIdx;
      const view = engineSnapshot.sides[sideIdx];
      if (!view) continue;
      for (const entry of pool[side]) {
        let petIdx = entry.entity != null ? view.pets.findIndex(
          (p) => typeof p?.entityId === "number" && p.entityId === entry.entity
        ) : -1;
        if (petIdx < 0) {
          const hits = view.pets.map(
            (p, i) => typeof p?.name === "string" && catalogNameKey(p.name) === catalogNameKey(entry.name) ? i : -1
          ).filter((i) => i >= 0);
          if (hits.length === 1) {
            petIdx = hits[0];
          } else {
            if (entry.entity != null) {
              diagLog(
                "auto",
                `\u534F\u8BAE\u6280\u80FD\u6C60\u8DF3\u8FC7\uFF08\u5B9E\u4F53 ${entry.entity} \u672A\u7ED1\u5F15\u64CE${hits.length > 1 ? "\u4E14\u540C\u540D\u6B67\u4E49" : "\u3001\u5168\u7B49\u540D\u672A\u547D\u4E2D"}\uFF09\uFF1A${side === "my" ? "\u6211" : "\u654C"}\u300C${entry.name}\u300D\uFF08\u7B49\u6CE8\u5165\u884C\u56DE\u586B\u540E\u81EA\u6108\uFF09`
              );
            } else if (hits.length > 1) {
              diagLog(
                "auto",
                `\u534F\u8BAE\u6280\u80FD\u6C60\u8DF3\u8FC7\uFF08\u65E0\u5B9E\u4F53\u4E14\u540C\u4FA7\u540C\u540D ${hits.length} \u53EA\u6B67\u4E49\uFF09\uFF1A${side === "my" ? "\u6211" : "\u654C"}\u300C${entry.name}\u300D\uFF08DBT-PROTO-019\uFF1A0x132c \u7F3A\u5E2D\u964D\u7EA7\uFF0C\u6B67\u4E49\u4E0D\u731C\uFF09`
              );
            }
            continue;
          }
        }
        const targets = entry.ids.map((id) => byId.get(id)).filter((s) => s != null).slice(0, 7);
        if (targets.length === 0) continue;
        const existingCount = (view.pets[petIdx].skills ?? []).filter(
          (s) => s.name !== "\u805A\u80FD" && s.name !== "\u649E\u51FB"
        ).length;
        if (targets.length < 4 && existingCount >= 4) {
          diagLog(
            "auto",
            `\u534F\u8BAE\u6280\u80FD\u6C60\u6682\u4E0D\u5B8C\u6574\uFF08${side === "my" ? "\u6211" : "\u654C"}\u300C${entry.name}\u300D${targets.length} \u6280 < \u5DF2\u6709 ${existingCount} \u6280\uFF09\u2192 \u4E0D\u8986\u76D6\u5B8C\u6574\u643A\u5E26\u9762`
          );
          continue;
        }
        const curNames = (view.pets[petIdx].skills ?? []).map((s) => s.name);
        let wrote = 0;
        for (let slot = 0; slot < targets.length; slot += 1) {
          const s = targets[slot];
          if (curNames[slot] && catalogNameKey(curNames[slot]) === catalogNameKey(s.name)) continue;
          const snap = {
            name: s.name,
            power: s.power ?? 0,
            type: s.type,
            category: s.category,
            priority: s.priority,
            energy_cost: Math.max(1, s.costBase),
            max_hits: s.maxHits,
            has_additional_effects: s.hasAdditionalEffects,
            transmission: s.transmission,
            has_burst: s.hasBurst,
            counter_type: s.counterType,
            is_combo: s.isCombo,
            is_interrupt: s.isInterrupt,
            is_charge_skill: s.isChargeSkill,
            is_swift: s.isSwift,
            is_common: s.isCommon,
            qiao_bian_scope: s.qiaoBianScope
          };
          const raw = replaceRuntimeSkill(sideIdx, petIdx, slot, JSON.stringify(snap));
          if (raw) {
            engineSnapshot = raw;
            wrote += 1;
          }
        }
        if (wrote > 0) {
          diagLog(
            "auto",
            `\u534F\u8BAE\u6280\u80FD\u6C60\u56DE\u5199\uFF08${source}\uFF09\uFF1A${side === "my" ? "\u6211" : "\u654C"}\u300C${entry.name}\u300D${wrote} \u69FD\uFF08\u6C60 ${targets.length} \u6280\u2014\u2014\u5B9E\u9645\u643A\u5E26\u9762${entry.entity != null ? `\uFF1B\u5B9E\u4F53 ${entry.entity} \u7CBE\u786E\u5B9A\u4F4D` : "\uFF1B\u65E0\u5B9E\u4F53\u964D\u7EA7\u5168\u7B49\u540D\u952E"}\uFF09`
          );
        }
      }
    }
    if (protocolSkillPoolKey !== "") pushMirrorNow();
  } catch (e) {
    diagLog("auto", `\u534F\u8BAE\u6280\u80FD\u6C60\u56DE\u5199\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\uFF09\uFF1A${String(e)}`);
  }
}
function driveEngineFromClosedRound(info) {
  if (!engineActive || !engineSnapshot) return;
  if (engineSnapshot.finished) {
    flushEngineTruthNow();
    if (!engineSnapshot) return;
    if (engineSnapshot.finished) {
      if (!engineFinishedWhileLiveLogged) {
        engineFinishedWhileLiveLogged = true;
        diagLog("auto", "\u6536\u675F\u9A71\u52A8\u8DF3\u8FC7\uFF1A\u5F15\u64CE\u4ECD\u5224\u7EC8\u5C40\u4E14\u534F\u8BAE\u672A\u7ED3\u7B97\uFF08\u771F\u503C\u6CE8\u5165\u672A\u80FD\u89E3\u51BB\u2014\u2014\u672C\u5C40\u505C\u6B62\u5F15\u64CE\u63A8\u8FDB\uFF0C\u9762\u677F\u6309\u534F\u8BAE\u771F\u503C\u663E\u793A\uFF09");
      }
      return;
    }
    diagLog("auto", "\u5F15\u64CE\u5047\u7EC8\u5C40\u89E3\u51BB\uFF08\u534F\u8BAE\u4ECD\u5BF9\u5C40\uFF09\uFF1A\u6309\u534F\u8BAE\u9635\u4EA1\u771F\u503C\u56DE\u6B63\u547D\u683C\u540E\u7EE7\u7EED\u63A8\u8FDB");
  }
  flushEngineTruthNow();
  if (!engineSnapshot) return;
  const protoTurnNow = getProtocolSnapshot().turnHint;
  const engineTurnNow = engineSnapshot.turn ?? mirrorTurn;
  if (protoTurnNow != null && engineTurnNow > protoTurnNow && !roundCloseSkipLogged) {
    roundCloseSkipLogged = true;
    diagLog(
      "auto",
      `\u6536\u675F\u9A71\u52A8\u8D85\u63A8\u4F46\u4E0D\u518D\u4E22\u5F03\uFF08\u5F15\u64CE ${engineTurnNow} > \u534F\u8BAE hint ${protoTurnNow}\uFF09\uFF1A\u6309\u771F\u5B9E\u52A8\u4F5C\u7167\u5E38\u7ED3\u7B97\uFF08F-155\uFF09`
    );
  }
  const pick = (rows) => {
    const skills = rows.map((r) => rowToCloseInput(r)).filter(
      (inp) => inp.kind === "skill" && !!inp.skillName
    );
    if (skills.length > 0) {
      const last = skills[skills.length - 1];
      return { kind: "use_skill", skillName: last.skillName, star: null };
    }
    const switches = rows.map((r) => rowToCloseInput(r)).filter(
      (inp) => inp.kind === "switch" && !!inp.switchToName
    );
    if (switches.length > 0) {
      const last = switches[switches.length - 1];
      return { kind: "switch_pet", petName: last.switchToName };
    }
    return { kind: "resonance_only" };
  };
  const targetFainted = (side, name) => {
    const view = engineSnapshot?.sides[side === "my" ? engineHomeIdx : 1 - engineHomeIdx];
    const pet = view?.pets.find((p) => nameMatches(p.name, name));
    return !!pet?.fainted;
  };
  let myAct = pick(info.my);
  if (myAct.kind === "switch_pet" && myAct.petName && targetFainted("my", myAct.petName)) {
    diagLog("auto", `\u6536\u675F\u9A71\u52A8\uFF1A\u6211\u65B9\u6362\u4EBA\u76EE\u6807\u300C${myAct.petName}\u300D\u5DF2\u9635\u4EA1 \u21D2 \u672C\u56DE\u5408\u964D\u7EA7\u5360\u4F4D\u63A8\u8FDB\uFF08R${info.round}\uFF09`);
    myAct = { kind: "resonance_only" };
  }
  let enemyAct = pick(info.enemy);
  if (enemyAct.kind === "switch_pet" && enemyAct.petName && targetFainted("enemy", enemyAct.petName)) {
    diagLog("auto", `\u6536\u675F\u9A71\u52A8\uFF1A\u654C\u65B9\u6362\u4EBA\u76EE\u6807\u300C${enemyAct.petName}\u300D\u5DF2\u9635\u4EA1 \u21D2 \u672C\u56DE\u5408\u964D\u7EA7\u5360\u4F4D\u63A8\u8FDB\uFF08R${info.round}\uFF09`);
    enemyAct = { kind: "resonance_only" };
  }
  const my = toEngineAction(myAct, "my") ?? { type: "resonance_only" };
  const enemy = toEngineAction(enemyAct, "enemy") ?? { type: "resonance_only" };
  const empty = info.my.length === 0 && info.enemy.length === 0;
  const beforeTurn = engineSnapshot.turn ?? mirrorTurn;
  const ok2 = stepEngineBoth(my, enemy);
  if (!ok2) return;
  const afterTurn = engineSnapshot?.turn ?? mirrorTurn;
  if (empty) {
    diagLog(
      "auto",
      `\u6536\u675F\u9A71\u52A8\xB7\u6F0F\u5E27\u4FDD\u5E95\uFF08ADR-132 P1\uFF09\uFF1AR${info.round} \u6574\u56DE\u5408\u6F0F\u91C7\uFF08\u6876\u7A7A\uFF0C${info.reason}\uFF09\u2192 \u4FDD\u5E95\u63A8\u8FDB ${beforeTurn}\u2192${afterTurn} + \u5F3A\u5236\u8986\u5199\u6821\u51C6`
    );
  } else {
    const fmt = (a) => a.kind === "use_skill" ? `\u6280\u80FD\u300C${a.skillName ?? "?"}\u300D` : a.kind === "switch_pet" ? `\u6362\u4EBA\u2192${a.petName ?? "?"}` : "\u5360\u4F4D";
    diagLog(
      "auto",
      `\u6536\u675F\u9A71\u52A8\uFF08ADR-132 P1\uFF09\uFF1AR${info.round} ${info.reason} \u6211=${fmt(myAct)} \u654C=${fmt(enemyAct)} \u2192 \u5F15\u64CE\u56DE\u5408 ${beforeTurn}\u2192${afterTurn}`
    );
  }
  {
    const logs = (engineSnapshot?.log ?? []).slice(-12);
    const interruptLogs = logs.filter((l) => l.includes("\u6253\u65AD") || l.includes("\u5E94\u5BF9\u6210\u529F"));
    if (interruptLogs.length > 0) {
      diagLog("auto", `\u5F15\u64CE\u5E94\u5BF9/\u6253\u65AD\uFF1A${interruptLogs.slice(-2).join(" | ")}`);
    }
    const enemySkill = enemyAct.kind === "use_skill" ? enemyAct.skillName ?? "" : "";
    if (enemySkill && logs.some((l) => l.includes("\u6253\u65AD") && l.includes(enemySkill))) {
      const line = info.enemy.find((a) => a.kind === "skill" && a.text.includes(enemySkill));
      if (line && !line.text.includes("\u6253\u65AD")) {
        const counter = myAct.kind === "use_skill" ? myAct.skillName ?? "\u5E94\u5BF9" : "\u5E94\u5BF9";
        line.text = `${line.text}\uFF08\u88AB\u3010${counter}\u3011\u6253\u65AD\uFF09`;
        diagLog("proto-truth", `\u56DE\u5408\u52A8\u6001\u6253\u65AD\u6807\u6CE8\uFF1A${line.text}`);
      }
    }
  }
  logRoundBoundaryFingerprint(info.round);
  flushEngineTruthNow(true);
  void syncEngineSkillsFromProtocolPool("\u56DE\u5408\u6536\u675F");
  const replayActions = getRoundHistory().find((r) => r.round === info.round)?.actions ?? [...info.my, ...info.enemy];
  captureReplayFrame({
    round: info.round,
    snap: engineSnapshot,
    actions: replayActions,
    degraded: engineMisaligned
  });
  recordTrainingTurn(info, my, enemy);
}
function recordTrainingTurn(info, my, enemy) {
  if (!engineActive) return;
  try {
    assistantTrainingRecorder.record(
      info.round,
      [...info.my, ...info.enemy].map((a) => a.text),
      my,
      enemy
    );
  } catch (e) {
    diagLog("auto", `\u8BAD\u7EC3\u6837\u672C\u56DE\u5408\u91C7\u96C6\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\uFF09\uFF1A${String(e)}`);
  }
}
function logRoundBoundaryFingerprint(round) {
  if (!engineActive || !engineSnapshot) return;
  const tr = getProtocolTruth();
  const diffs = [];
  const deadNames = new Set(getProtocolDeathNames());
  for (const side of ["my", "enemy"]) {
    const sideIdx = side === "my" ? engineHomeIdx : 1 - engineHomeIdx;
    const view = engineSnapshot.sides[sideIdx] ?? null;
    if (!view) continue;
    const tag = side === "my" ? "\u6211" : "\u654C";
    const chainActive = (side === "my" ? tr.my?.activeName : tr.enemy?.activeName) ?? "";
    const cur = view.pets[view.current_idx] ?? null;
    if (chainActive && cur && cur.name && !nameMatches(cur.name, chainActive)) {
      diffs.push(`${tag}\u51FA\u6218 \u5F15\u64CE\u300C${cur.name}\u300D\u2260\u534F\u8BAE\u300C${chainActive}\u300D`);
    }
    const roster = (side === "my" ? tr.my?.rosterNames : tr.enemy?.rosterNames) ?? [];
    roster.forEach((nm) => {
      if (!nm) return;
      const pet = view.pets.find((p) => nameMatches(p.name, nm));
      if (!pet) return;
      const chainDead = deadNames.has(nm);
      if (chainDead !== pet.fainted) {
        diffs.push(`${tag}\u300C${nm}\u300D\u9635\u4EA1 \u5F15\u64CE=${pet.fainted ? "\u4EA1" : "\u6D3B"} \u534F\u8BAE=${chainDead ? "\u4EA1" : "\u6D3B"}`);
      }
      const hp = side === "my" ? tr.my?.hpByName?.[nm] : tr.enemy?.hpByName?.[nm];
      if (hp && hp.hpMax > 0 && pet.max_hp > 0 && Math.abs(hp.hp - pet.hp) > 1) {
        diffs.push(`${tag}\u300C${nm}\u300DHP \u5F15\u64CE=${pet.hp} \u534F\u8BAE=${hp.hp}`);
      }
    });
  }
  diagLog(
    "proto-truth",
    `[\u6307\u7EB9\xB7\u5F3A\u7EF4] R${round}\uFF1A${diffs.length ? `${diffs.slice(0, 8).join("\uFF1B")}${diffs.length > 8 ? ` \u2026\u5171${diffs.length}\u9879` : ""}\uFF08\u8986\u5199\u6821\u51C6\uFF09` : "\u65E0\u5DEE\u5F02"}`
  );
}
async function maybeAutoImportTeam(source, names) {
  try {
    const roster = names && names.some(Boolean) ? names : getProtocolLineupNames("my");
    const res = await tryAutoImportTeam(roster, source);
    if (!res) return;
    applyImportedTeamToEngine(res.pets, roster, source);
  } catch (e) {
    diagLog("team-import", `\u81EA\u52A8\u4EE3\u5165\u89E6\u53D1\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\uFF09\uFF1A${String(e)}`);
  }
}
function importMatchNorm(n) {
  return resolvePetNameForMatch(n).replace(/[\u200b-\u200d\ufeff\s]/g, "").trim();
}
function findRosterSlotForImported(want, rosterNorm) {
  if (!want) return -1;
  const exact = rosterNorm.findIndex((n) => n !== "" && n === want);
  if (exact >= 0) return exact;
  const cands = [];
  rosterNorm.forEach((n, i) => {
    if (!n || n === want) return;
    if (Math.abs(n.length - want.length) <= 1 && levenshteinAtMost1(n, want)) cands.push(i);
  });
  return cands.length === 1 ? cands[0] : -1;
}
function applyImportedTeamToEngine(pets, rosterNames, source) {
  if (!engineActive || !engineSnapshot) {
    diagLog("team-import", `\u5E26\u5165\u914D\u7F6E\u56DE\u6CE8\u5F15\u64CE\u8DF3\u8FC7\uFF08\u4F1A\u8BDD\u672A\u5EFA\uFF1B\u64AD\u79CD\u5C06\u81EA\u52A8\u6D88\u8D39\u4EE3\u5165\u2014\u2014${source}\uFF09`);
    return;
  }
  const map = engineSlotMapState.my;
  if (!map) {
    diagLog("team-import", `\u5E26\u5165\u914D\u7F6E\u56DE\u6CE8\u8DF3\u8FC7\uFF1A\u64AD\u79CD\u69FD\u4F4D\u6620\u5C04\u7F3A\u5E2D\uFF08${source}\uFF09`);
    return;
  }
  const rosterNorm = rosterNames.map((n) => n ? importMatchNorm(n) : "");
  let applied = 0;
  let unmatched = 0;
  for (const pet of pets) {
    if (!pet) continue;
    const petName = typeof pet.name === "string" ? pet.name : "";
    if (!petName) continue;
    const want = importMatchNorm(petName);
    const slot = findRosterSlotForImported(want, rosterNorm);
    if (slot < 0 || map[slot] < 0) {
      unmatched += 1;
      continue;
    }
    const rosterName = (rosterNames[slot] ?? "").trim();
    const petForUpsert = rosterName && rosterName !== petName ? { ...pet, name: rosterName } : pet;
    try {
      const raw = upsertSidePet(engineHomeIdx, map[slot], JSON.stringify(petForUpsert));
      if (raw) {
        engineSnapshot = raw;
        applied += 1;
      }
    } catch (e) {
      diagLog("team-import", `\u5E26\u5165\u56DE\u6CE8\u300C${petName}\u300D\u5F02\u5E38\uFF1A${String(e)}`);
    }
  }
  if (applied > 0) {
    flushEngineTruthNow();
    adoptEngineSnapshot(engineSnapshot);
    protocolSkillPoolKey = "";
    void syncEngineSkillsFromProtocolPool("\u5E26\u5165\u56DE\u6CE8");
    diagLog(
      "team-import",
      `\u5E26\u5165\u914D\u7F6E\u56DE\u6CE8\u5F15\u64CE\uFF1A${applied} \u69FD\u539F\u4F4D\u66FF\u6362\uFF08\u6309\u540D\u5BF9\u4F4D\uFF1B\u771F\u914D\u7F6E\u751F\u6548\uFF0CHP/\u9635\u4EA1\u7531\u771F\u503C\u6CE8\u5165\u7EED\u4FDD\u2014\u2014${source}\uFF09${unmatched > 0 ? `\uFF1B\u672A\u5BF9\u4F4D ${unmatched} \u69FD\uFF08\u7559\u75D5\uFF09` : ""}`
    );
  } else if (unmatched > 0) {
    diagLog("team-import", `\u5E26\u5165\u914D\u7F6E\u56DE\u6CE8\uFF1A0 \u69FD\u53EF\u5BF9\u4F4D\uFF08\u672A\u5BF9\u4F4D ${unmatched}\u2014\u2014\u540D\u5355/\u961F\u4F0D\u540D\u5B57\u53E3\u5F84\u5F85\u67E5\uFF0C${source}\uFF09`);
  }
}
registerPetNameAliasProvider({
  normalizeForMatch: resolvePetNameForMatch,
  candidatesFor: petAliasCandidatesFor
});
async function applyStarterCorrectionToEngine(corr) {
  if (!engineActive || !engineSnapshot) {
    diagLog("auto", "\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\u8DF3\u8FC7\uFF1A\u5F15\u64CE\u4F1A\u8BDD\u672A\u5EFA\uFF08\u4E0B\u8F6E\u64AD\u79CD\u5373\u5E26\u4FEE\u6B63\uFF1B\u663E\u793A\u94FE\u4E0D\u53D7\u5F71\u54CD\uFF09");
    return;
  }
  try {
    const [catalog, skillList] = await Promise.all([loadPetCatalog(), loadSkillCatalog()]);
    const byName = buildCatalogNameIndex(catalog);
    const skillById2 = new Map(skillList.map((s) => [s.id, s]));
    const sideIdx = corr.side === "my" ? engineHomeIdx : 1 - engineHomeIdx;
    const sideView = engineSnapshot.sides[sideIdx] ?? null;
    if (!sideView) {
      diagLog("auto", `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\u8DF3\u8FC7\uFF1A${corr.side === "my" ? "\u6211" : "\u654C"}\u4FA7\u89C6\u56FE\u7F3A\u5E2D\uFF08\u5F15\u64CE\u5FEB\u7167\u7F3A\u4FA7\uFF09`);
      return;
    }
    const slotMap = corr.side === "my" ? engineSlotMapState.my : engineSlotMapState.enemy;
    const renames = [];
    let changed = false;
    for (let i = 0; i < 6; i += 1) {
      const prev = (corr.prevNames[i] ?? "").trim();
      const next = (corr.names[i] ?? "").trim();
      if (!next || next === prev) continue;
      const engineIdx = slotMap && slotMap[i] >= 0 ? slotMap[i] : -1;
      const pet = engineIdx >= 0 ? sideView.pets[engineIdx] : void 0;
      if (!pet) {
        diagLog("auto", `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\uFF1A\u69FD ${i + 1}\u300C${next}\u300D\u65E0\u69FD\u4F4D\u6620\u5C04/\u65E0\u53EF\u5B9A\u4F4D\u5BA0\u7269\uFF08\u4E0B\u8F6E\u6CE8\u5165\u6309\u884C\u951A\u751F\u6548\uFF09`);
        continue;
      }
      const isPlaceholder = !pet.name || pet.name.startsWith("\u672A\u77E5\u7CBE\u7075");
      const hit = byName.get(catalogNameKey(next));
      if (isPlaceholder) {
        if (!hit) {
          diagLog("auto", `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\uFF1A\u69FD ${i + 1} \u5360\u4F4D\u69FD\u4E14\u300C${next}\u300D\u56FE\u9274\u672A\u547D\u4E2D \u21D2 \u4EC5\u6539\u540D\u7559\u771F\u8EAB\u5F85\u63ED\u793A`);
          renames.push({ old: pet.name, new: next });
          continue;
        }
        const formName = (corr.forms[i] ?? "").trim();
        let formEntry = hit.form;
        if (formName) {
          const norm = (x) => x.replace(/（.*）$/, "").trim();
          const target = norm(formName);
          const picked = hit.family.forms.find((f) => norm(f.formName) === target) ?? hit.family.forms.find(
            (f) => norm(f.formName).includes(target) || target.includes(norm(f.formName))
          );
          if (picked) formEntry = picked;
        }
        const cap = corr.side === "my" ? 7 : 4;
        const defaultSkillIds = formEntry.skills.map((l) => skillById2.get(l.skillId)).filter((x) => x != null && x.name !== "\u649E\u51FB").sort((a, b) => (b.power ?? 0) - (a.power ?? 0)).slice(0, cap).map((x) => x.id);
        const petObj = toWasmPetForm(
          formEntry,
          null,
          skillById2,
          void 0,
          null,
          defaultSkillIds,
          void 0,
          hit.family.forms
        );
        const raw = upsertSidePet(sideIdx, engineIdx, JSON.stringify(petObj));
        if (raw) engineSnapshot = raw;
        changed = true;
        diagLog(
          "auto",
          `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\uFF08\u5360\u4F4D\u6362\u771F\u8EAB\uFF09\uFF1A${corr.side === "my" ? "\u6211" : "\u654C"}\u69FD ${i + 1}\u300C${pet.name}\u300D\u2192\u300C${next}\u300D${formEntry.formName ? `\uFF08\u5F62\u6001 ${formEntry.formName}\uFF09` : ""}\u2014\u2014\u56FE\u9274\u914D\u7F6E + \u6280\u80FD\u6C60\u524D 4 \u5165\u4EFF\u771F`
        );
      } else if (pet.name !== next) {
        const prevHit = byName.get(catalogNameKey(pet.name));
        const prevUid = prevHit?.form.formUid ?? "";
        const sameForm = !!hit && prevUid === hit.form.formUid;
        if (hit && !sameForm) {
          const formName = (corr.forms[i] ?? "").trim();
          let formEntry = hit.form;
          if (formName) {
            const norm = (x) => x.replace(/（.*）$/, "").trim();
            const target = norm(formName);
            const picked = hit.family.forms.find((f) => norm(f.formName) === target) ?? hit.family.forms.find(
              (f) => norm(f.formName).includes(target) || target.includes(norm(f.formName))
            );
            if (picked) formEntry = picked;
          }
          const cap = corr.side === "my" ? 7 : 4;
          const defaultSkillIds = formEntry.skills.map((l) => skillById2.get(l.skillId)).filter((x) => x != null && x.name !== "\u649E\u51FB").sort((a, b) => (b.power ?? 0) - (a.power ?? 0)).slice(0, cap).map((x) => x.id);
          const petObj = toWasmPetForm(
            formEntry,
            null,
            skillById2,
            void 0,
            null,
            defaultSkillIds,
            void 0,
            hit.family.forms
          );
          const raw = upsertSidePet(sideIdx, engineIdx, JSON.stringify(petObj));
          if (raw) engineSnapshot = raw;
          changed = true;
          diagLog(
            "auto",
            `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\uFF08\u6539\u540D\u6362\u771F\u8EAB\uFF09\uFF1A${corr.side === "my" ? "\u6211" : "\u654C"}\u69FD ${i + 1}\u300C${pet.name}\u300D\u2192\u300C${next}\u300D${formEntry.formName ? `\uFF08\u5F62\u6001 ${formEntry.formName}\uFF09` : ""}\u2014\u2014\u79CD\u65CF\u503C/\u5C5E\u6027\u968F\u4FEE\u6B63\u91CD\u7B97\uFF08\u65E7\u5F62\u6001 ${prevHit?.form.petName ?? pet.name}\uFF09`
          );
        } else {
          renames.push({ old: pet.name, new: next });
        }
      }
    }
    if (renames.length > 0) {
      const receipt = flushEngineRenames(corr.side, renames);
      changed = true;
      diagLog(
        "auto",
        `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\uFF08\u6539\u540D\uFF0C\u540C\u5B9E\u4F8B\u2260\u6362\u4EBA\uFF09\uFF1A${renames.map((r) => `${r.old}\u2192${r.new}`).join("\u3001")}\uFF5C\u5F15\u64CE\u56DE\u6267 ${receipt ?? "\uFF08\u6CE8\u5165\u5668\u7F3A\u5E2D\uFF09"}`
      );
    }
    if (changed) {
      flushEngineTruthNow();
      adoptEngineSnapshot(engineSnapshot);
      protocolSkillPoolKey = "";
      void syncEngineSkillsFromProtocolPool("\u4FEE\u6B63\u56DE\u6CE8");
      diagLog("auto", `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\u5B8C\u6210\uFF08${corr.side === "my" ? "\u6211" : "\u654C"}\u65B9\uFF09\uFF1A\u771F\u503C\u5373\u65F6\u6CE8\u5165\u5DF2\u89E6\u53D1\uFF08HP/\u9635\u4EA1/\u51FA\u6218\u540D\u6309\u884C\u951A\u5BF9\u9F50\uFF09`);
    }
  } catch (e) {
    diagLog("auto", `\u4FEE\u6B63\u56DE\u6CE8\u5F15\u64CE\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\u663E\u793A\u94FE\uFF09\uFF1A${String(e)}`);
  }
}
function toEngineAction(action, side) {
  if (!engineSnapshot) return null;
  if (action.kind === "resonance_only") return { type: "resonance_only" };
  const sideIdx = side === "my" ? engineHomeIdx : 1 - engineHomeIdx;
  const sideView = engineSnapshot.sides[sideIdx] ?? null;
  if (!sideView) return null;
  const pet = sideView.pets[sideView.current_idx] ?? null;
  if (action.kind === "use_skill") {
    const rawName = action.skillName ?? "";
    const normalizeSkillName = (s) => normalizeTradToSimp(catalogNameKey(s.replace(/^应对！/, "").replace(/（[^）]*）\s*$/, "").trim()));
    const exactIdx = pet && rawName ? pet.skills.findIndex((s) => s.name === rawName) : -1;
    const wanted = rawName ? normalizeSkillName(rawName) : "";
    const idx = exactIdx >= 0 ? exactIdx : wanted && pet ? pet.skills.findIndex((s) => {
      const n = normalizeSkillName(s.name);
      return n === wanted || n.length > 0 && wanted.length > 0 && (n.includes(wanted) || wanted.includes(n));
    }) : -1;
    if (idx >= 0) return { type: "use_skill", skill_index: idx, use_resonance: false };
    return { type: "resonance_only" };
  }
  const targetName = action.petName;
  const switchIdx = targetName ? sideView.pets.findIndex(
    (p, i) => i !== sideView.current_idx && !p.fainted && catalogNameKey(p.name) === catalogNameKey(targetName)
  ) : -1;
  if (switchIdx >= 0) return { type: "switch_pet", pet_index: switchIdx, use_resonance: false };
  return { type: "resonance_only" };
}
var preparedEngineTurn = -1;
function prepareNextEngineTurn() {
  if (!engineActive || engineMisaligned || !engineSnapshot || engineSnapshot.finished) return;
  const turn = engineSnapshot.turn ?? mirrorTurn;
  if (preparedEngineTurn === turn) return;
  try {
    let snap = battlePrepareTurn();
    for (let i = 0; i < 4 && snap && snap.pending && !snap.finished; i += 1) {
      const pending = snap.pending;
      if (pending.type === "switch" && pending.alive.length > 0) {
        snap = battleResolveSwitch(pending.alive[0]);
      } else if (pending.type === "skill_reselect") {
        snap = battleResolveSkillReselect(pending.side_idx, 0);
      } else if (pending.type === "evolution") {
        snap = battleResolveEvolution(pending.side_idx, 0);
      } else {
        break;
      }
      const again = battlePrepareTurn();
      if (again) snap = again;
    }
    if (!snap) return;
    engineSnapshot = snap;
    preparedEngineTurn = snap.turn ?? turn;
    if (snap.finished) engineActive = false;
    adoptEngineSnapshot(snap);
  } catch (e) {
    diagLog("auto", `\u56DE\u5408\u51C6\u5907\u5F02\u5E38\uFF08\u4E0D\u963B\u65AD\uFF09\uFF1A${String(e)}`);
  }
}
function stepEngineBoth(my, enemy) {
  if (!engineActive || !engineSnapshot || engineSnapshot.finished) return false;
  try {
    let snap = battleStepBoth(my, enemy);
    for (let i = 0; i < 4 && snap.pending && !snap.finished; i += 1) {
      const pending = snap.pending;
      if (pending.type === "switch" && pending.alive.length > 0) {
        snap = battleResolveSwitch(pending.alive[0]);
      } else if (pending.type === "skill_reselect") {
        snap = battleResolveSkillReselect(pending.side_idx, 0);
      } else if (pending.type === "evolution") {
        snap = battleResolveEvolution(pending.side_idx, 0);
      } else {
        break;
      }
    }
    engineSnapshot = snap;
    if (snap.finished) engineActive = false;
    if (!snap.finished) prepareNextEngineTurn();
    return true;
  } catch (e) {
    diagLog("auto", `\u5F15\u64CE\u63A8\u8FDB\u5F02\u5E38\uFF1A${String(e)}`);
    return false;
  }
}
var roundCloseSkipLogged = false;
var engineFinishedWhileLiveLogged = false;

// smoke_f40f41.ts
var passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`  \u2713 ${name}`);
}
var index = /* @__PURE__ */ new Map([
  ["\u9ED1\u732B\u5DEB\u5E08", { skillIds: /* @__PURE__ */ new Set([7050201]), traitNames: /* @__PURE__ */ new Set(["\u76EE\u7A7A"]) }],
  ["\u767D\u91D1\u72EC\u89D2\u517D", { skillIds: /* @__PURE__ */ new Set([7050202]), traitNames: /* @__PURE__ */ new Set(["\u5723\u5149\u5B88\u62A4"]) }],
  ["\u7FFC\u9F99", { skillIds: /* @__PURE__ */ new Set([7050201, 7050203]), traitNames: /* @__PURE__ */ new Set(["\u98DE\u884C\u4E13\u5BB6"]) }],
  ["\u5316\u8776", { skillIds: /* @__PURE__ */ new Set([7130001]), traitNames: /* @__PURE__ */ new Set(["\u8715\u53D8"]) }]
]);
console.log("F-41 attributeByCatalog\uFF08\u56FE\u9274\u53CD\u67E5\u5F52\u5C5E\uFF09\uFF1A");
ok("\u552F\u4E00\u547D\u4E2D \u2192 \u7CBE\u786E\u5230\u7CBE\u7075\uFF08\u654C\u4FA7\uFF09", () => {
  const r = attributeByCatalog(7050202, false, "", [
    { side: "my", names: ["\u9ED1\u732B\u5DEB\u5E08"] },
    { side: "enemy", names: ["\u767D\u91D1\u72EC\u89D2\u517D", "\u7FFC\u9F99"] }
  ], index);
  assert.deepStrictEqual(r, { side: "enemy", pet: "\u767D\u91D1\u72EC\u89D2\u517D", candidates: 1, crossSide: false });
});
ok("\u540C\u4FA7\u591A\u5019\u9009 \u2192 \u53EA\u5B9A\u4FA7\u522B\uFF08pet \u7F6E\u7A7A\uFF0C\u884C\u6587\u8865\u524D\u7F00\uFF09", () => {
  const r = attributeByCatalog(7050201, false, "", [
    { side: "my", names: ["\u5316\u8776"] },
    { side: "enemy", names: ["\u9ED1\u732B\u5DEB\u5E08", "\u7FFC\u9F99"] }
  ], index);
  assert.deepStrictEqual(r, { side: "enemy", pet: "", candidates: 2, crossSide: false });
});
ok("\u8DE8\u4FA7\u6B67\u4E49 \u2192 crossSide\uFF08\u8C03\u7528\u65B9\u56DE\u5408\u6536\u655B\uFF0C\u672C\u51FD\u6570\u4E0D\u731C\uFF09", () => {
  const r = attributeByCatalog(7050201, false, "", [
    { side: "my", names: ["\u9ED1\u732B\u5DEB\u5E08"] },
    { side: "enemy", names: ["\u7FFC\u9F99"] }
  ], index);
  assert.deepStrictEqual(r, { side: "unknown", pet: "", candidates: 2, crossSide: true });
});
ok("\u7279\u6027\u6BB5\uFF08200xxx \u4E0D\u5165\u6C60\uFF09\u6309\u7279\u6027\u540D\u53CD\u67E5 \u2192 \u7CBE\u786E\u5230\u7CBE\u7075", () => {
  const r = attributeByCatalog(2000295, true, "\u76EE\u7A7A", [
    { side: "my", names: ["\u7FFC\u9F99"] },
    { side: "enemy", names: ["\u9ED1\u732B\u5DEB\u5E08"] }
  ], index);
  assert.deepStrictEqual(r, { side: "enemy", pet: "\u9ED1\u732B\u5DEB\u5E08", candidates: 1, crossSide: false });
});
ok("\u7279\u6027\u540D\u5305\u542B\u5F0F\u5339\u914D\uFF08\u7D22\u5F15\u957F\u540D \u2283 \u65BD\u653E\u77ED\u540D\uFF09", () => {
  const r = attributeByCatalog(2000296, true, "\u5B88\u62A4", [
    { side: "my", names: ["\u767D\u91D1\u72EC\u89D2\u517D"] },
    { side: "enemy", names: ["\u7FFC\u9F99"] }
  ], index);
  assert.deepStrictEqual(r, { side: "my", pet: "\u767D\u91D1\u72EC\u89D2\u517D", candidates: 1, crossSide: false });
});
ok("\u540D\u5355\u6635\u79F0\u4E0D\u5728\u7D22\u5F15 \u21D2 \u8DF3\u8FC7\u4E0D\u8BEF\u62A5\uFF08\u5269\u4F59\u552F\u4E00\u5019\u9009\u53EF\u91C7\u4FE1\uFF09", () => {
  const r = attributeByCatalog(7050201, false, "", [
    { side: "my", names: ["\u9ED1\u732B\u5DEB\u5E08"] },
    { side: "enemy", names: ["\u653E\u54E8\u5C0F\u72D0\u7374"] }
    // 玩家昵称（V42j），图鉴无此键
  ], index);
  assert.deepStrictEqual(r, { side: "my", pet: "\u9ED1\u732B\u5DEB\u5E08", candidates: 1, crossSide: false });
});
ok("\u96F6\u547D\u4E2D \u2192 unknown\uFF08\u6302\u8D77\u7528\u6237\u70B9\u9009\u8DEF\u5F84\u4FDD\u6301\uFF09", () => {
  const r = attributeByCatalog(9999999, false, "", [
    { side: "my", names: ["\u9ED1\u732B\u5DEB\u5E08"] },
    { side: "enemy", names: ["\u7FFC\u9F99"] }
  ], index);
  assert.deepStrictEqual(r, { side: "unknown", pet: "", candidates: 0, crossSide: false });
});
ok("\u5F62\u6001\u540E\u7F00\u5265\u79BB\uFF1Aroster\u300C\u5316\u8776\uFF08\u5E73\u5E38\u7684\u6837\u5B50\uFF09\u300D\u547D\u4E2D\u7D22\u5F15\u952E\u300C\u5316\u8776\u300D", () => {
  const r = attributeByCatalog(7130001, false, "", [
    { side: "my", names: [] },
    { side: "enemy", names: ["\u5316\u8776\uFF08\u5E73\u5E38\u7684\u6837\u5B50\uFF09"] }
  ], index);
  assert.deepStrictEqual(r, { side: "enemy", pet: "\u5316\u8776\uFF08\u5E73\u5E38\u7684\u6837\u5B50\uFF09", candidates: 1, crossSide: false });
});
console.log("F-40 pickEnforceTargetSlot\uFF08\u540D\u5355\u6267\u884C\u69FD\u4F4D\u51B3\u7B56\uFF09\uFF1A");
var rosterHas = (roster) => (pn) => roster.includes(pn);
var ROSTER = ["\u9ED1\u732B\u5DEB\u5E08", "\u767D\u91D1\u72EC\u89D2\u517D", "\u5723\u6C34\u5B88\u62A4", "\u96EA\u5F71\u5A03\u5A03", "\u5BC2\u706D\u9AA8\u9F99", "\u5C16\u5634\u72D0\u4ED9"];
ok("F-40 \u539F\u6848\uFF1A\u5E7B\u5F71\u677F\u51F3 + \u5360\u4F4D\u5E76\u5B58 \u21D2 \u5360\u4F4D\u69FD\u4F18\u5148\uFF08\u5E7B\u5F71\u968F\u540E\u9010\u540D\u6D88\u5316\uFF09", () => {
  const pets = [
    { name: "\u9ED1\u732B\u5BC6\u63A2" },
    { name: "\u672A\u77E5\u7CBE\u70752" },
    { name: "\u5F69\u8679\u72EC\u89D2\u517D" },
    { name: "\u767D\u91D1\u72EC\u89D2\u517D" },
    { name: "\u672A\u77E5\u7CBE\u70755" },
    { name: "\u9ED1\u732B\u5DEB\u5E08" }
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: "placeholder" });
});
ok("\u5360\u4F4D\u8017\u5C3D \u21D2 \u843D\u5E7B\u5F71\u69FD\uFF08\u8D8A\u6C60\u540D\u5B57\u7684\u677F\u51F3\u4F4D\u88AB\u540D\u5355\u771F\u8EAB\u66FF\u6362\uFF09", () => {
  const pets = [
    { name: "\u767D\u91D1\u72EC\u89D2\u517D" },
    { name: "\u9ED1\u732B\u5BC6\u63A2" },
    { name: "\u5F69\u8679\u72EC\u89D2\u517D" },
    { name: "\u9ED1\u732B\u5DEB\u5E08" },
    { name: "\u5723\u6C34\u5B88\u62A4" },
    { name: "\u96EA\u5F71\u5A03\u5A03" }
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: "phantom" });
});
ok("\u573A\u4E0A\u69FD\u907F\u8BA9\uFF1A\u5E7B\u5F71\u5728\u573A\u4E0A\u3001\u573A\u4E0B\u6709\u5360\u4F4D \u21D2 \u9009\u573A\u4E0B\uFF08\u9632\u4E2D\u9014\u6362\u8840\u6253\u65AD\u63A8\u6F14\uFF09", () => {
  const pets = [
    { name: "\u9ED1\u732B\u5BC6\u63A2" },
    { name: "\u672A\u77E5\u7CBE\u70752" },
    { name: "\u767D\u91D1\u72EC\u89D2\u517D" },
    { name: "\u9ED1\u732B\u5DEB\u5E08" },
    { name: "\u5723\u6C34\u5B88\u62A4" },
    { name: "\u96EA\u5F71\u5A03\u5A03" }
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: "placeholder" });
});
ok("\u4EC5\u573A\u4E0A\u4E3A\u5E7B\u5F71 \u21D2 \u624D\u843D\u573A\u4E0A\uFF08\u539F\u4F4D\u6362\u771F\u8EAB\uFF0C\u4E0E\u63ED\u793A\u94FE\u9996\u63ED\u8BED\u4E49\u4E00\u81F4\uFF09", () => {
  const pets = [
    { name: "\u9ED1\u732B\u5BC6\u63A2" },
    { name: "\u767D\u91D1\u72EC\u89D2\u517D" },
    { name: "\u9ED1\u732B\u5DEB\u5E08" },
    { name: "\u5723\u6C34\u5B88\u62A4" },
    { name: "\u96EA\u5F71\u5A03\u5A03" },
    { name: "\u5BC2\u706D\u9AA8\u9F99" }
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 0, kind: "phantom" });
});
ok("6 \u69FD\u5168\u88AB\u540D\u5355\u95ED\u5305\u5360\u7528 \u21D2 -1\uFF08\u65E0\u53EF\u843D\u69FD\uFF0C\u4E0D\u786C\u9020\u7B2C\u4E03\u69FD\uFF09", () => {
  const pets = ROSTER.map((name) => ({ name }));
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: -1, kind: "none" });
});
ok("\u7A7A\u540D\u69FD\u540C\u5360\u4F4D\u8BED\u4E49\uFF08\u9632\u5FA1\u65E7\u6570\u636E\u7A7A\u540D\uFF09", () => {
  const pets = [
    { name: "\u9ED1\u732B\u5DEB\u5E08" },
    { name: null },
    { name: "\u767D\u91D1\u72EC\u89D2\u517D" },
    { name: "\u5723\u6C34\u5B88\u62A4" },
    { name: "\u96EA\u5F71\u5A03\u5A03" },
    { name: "\u5BC2\u706D\u9AA8\u9F99" }
  ];
  const r = pickEnforceTargetSlot(pets, rosterHas(ROSTER), 0);
  assert.deepStrictEqual(r, { idx: 1, kind: "placeholder" });
});
console.log(`smoke_f40f41: ${passed} passed`);
/*! Bundled license information:

mime-db/index.js:
  (*!
   * mime-db
   * Copyright(c) 2014 Jonathan Ong
   * Copyright(c) 2015-2022 Douglas Christopher Wilson
   * MIT Licensed
   *)

mime-types/index.js:
  (*!
   * mime-types
   * Copyright(c) 2014 Jonathan Ong
   * Copyright(c) 2015 Douglas Christopher Wilson
   * MIT Licensed
   *)

react/cjs/react.production.js:
  (**
   * @license React
   * react.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react/cjs/react.development.js:
  (**
   * @license React
   * react.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react/cjs/react-jsx-runtime.production.js:
  (**
   * @license React
   * react-jsx-runtime.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react/cjs/react-jsx-runtime.development.js:
  (**
   * @license React
   * react-jsx-runtime.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react-dom/cjs/react-dom.production.js:
  (**
   * @license React
   * react-dom.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react-dom/cjs/react-dom.development.js:
  (**
   * @license React
   * react-dom.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)
*/
